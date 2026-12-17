const config = require('../config')
const client = require('./client')
const { createUsageSource, measuredUsage } = require('./usageSource')
const { selectTurns } = require('./usageGraph')
const { aggregateUsage, pairKey, tokenKeys } = require('./aggregateUsage')

// The analytics fingerprint covers the last sync. Compare the requested
// fact to live measurements too, including turns finished since that sync.
const resolveFact = (item, fact, warn) => {
  const { sessionId, runId, turn, member, kind } = item
  const provider = turn?.provider ?? member?.metadata.provider ?? null
  const model = turn?.model ?? member?.metadata.model ?? null
  const roles = [...item.roles].sort()
  const local = item.local || { usage: measuredUsage(null), durationMs: null }
  let freshness = fact?.freshness || 'unavailable'
  if (freshness === 'current' && (
    fact.status !== (turn?.status ?? null) ||
    fact.durationMs !== (local.durationMs == null ? null : Math.round(local.durationMs)) ||
    tokenKeys.some(key => local.usage[key] != null && fact.usage?.[key] !== local.usage[key]) ||
    (fact.usage && tokenKeys.every(key => local.usage[key] == null))
  )) freshness = 'stale'
  const current = freshness === 'current'
  if (!current) warn('facts_' + freshness, item)
  const usage = Object.fromEntries(tokenKeys.map(key => [
    key, current && local.usage[key] != null ? fact.usage[key] : local.usage[key],
  ]))
  const coverage = usage.input != null && usage.output != null ? 'complete'
    : tokenKeys.some(key => usage[key] != null) ? 'partial' : 'missing'
  if (coverage !== 'complete') warn(coverage + '_usage', item)
  const durationMs = current ? fact.durationMs : local.durationMs
  if (durationMs == null) warn('missing_duration', item)
  return {
    sessionId, runId, kind, roles, role: roles[0] || null, provider, model,
    ...(kind === 'delegated' ? { parentSessionId: turn.parentSessionId, parentRunId: turn.parentRunId } : {}),
    mode: turn?.mode ?? null, status: current ? fact.status : turn?.status ?? null,
    workflow: Boolean(turn?.workflow), continuationOf: turn?.continuationOf ?? null,
    startedAt: turn?.startedAt ?? null, endedAt: turn?.endedAt ?? null, durationMs,
    usage, coverage, freshness, source: current ? 'analytics' : member ? 'workspace' : null,
  }
}

// Use one instance per request, after workspace authorization. Concurrent
// sections share a batch and a single promise per exact pair.
const bindUsage = (workspaceId, source) => {
  const cache = new Map()
  const pending = new Map()
  const flush = async () => {
    const batch = new Map(pending)
    pending.clear()
    let results
    try {
      const facts = await client.runUsage(workspaceId, [...batch.values()])
      results = new Map(facts.map(fact => [pairKey(fact), fact]))
    } catch { results = new Map() }
    for (const [key, item] of batch) item.resolve(results.get(key))
  }
  const request = item => {
    if (!item.turn && !item.local?.recorded) return null
    const key = pairKey(item)
    if (!cache.has(key)) {
      cache.set(key, new Promise(resolve => {
        if (!pending.size) queueMicrotask(flush)
        pending.set(key, { sessionId: item.sessionId, runId: item.runId, resolve })
      }))
    }
    return cache.get(key)
  }

  const lookup = async (pairs, options = {}, expand = false, omitRoot = false) => {
    const warnings = []
    const warn = (code, pair) => warnings.push(pair ? { code, sessionId: pair.sessionId, runId: pair.runId } : { code })
    const selected = selectTurns(workspaceId, source, pairs, {
      expand, includeWorkflow: options.includeWorkflow === true, warn,
    })
    const items = omitRoot ? selected.slice(1) : selected
    const facts = await Promise.all(items.map(request))
    const turns = items.map((item, index) => resolveFact(item, facts[index], warn))
    return aggregateUsage([{ workspaceId, turns, warnings }])
  }
  const groupUsage = async (target, options) => {
    const group = source.group(target)
    const branch = await lookup(group.pairs, options, true)
    return aggregateUsage([branch], group)
  }

  return {
    group: source.group,
    session: source.session,
    turns: (pairs, options) => lookup(pairs, options),
    descendants: (pair, options) => lookup([pair], options, true, true),
    expand: (pairs, options) => lookup(pairs, options, true),
    groupUsage,
  }
}

const createRunUsage = (workspaceId, writeDir = config.writeDir) =>
  bindUsage(workspaceId, createUsageSource(workspaceId, writeDir))

// The host needs the same state and turn identities used by the usage reader.
// Neither raw group state nor saved descriptors enter a usage response.
const createReportUsage = (workspaceId, writeDir = config.writeDir) => {
  const source = createUsageSource(workspaceId, writeDir)
  return {
    usage: bindUsage(workspaceId, source),
    snapshot: source.snapshot,
    savedTurn: (sessionId, runId) => source.member(sessionId)?.load(runId),
  }
}

module.exports = { createRunUsage, createReportUsage, aggregateUsage }
