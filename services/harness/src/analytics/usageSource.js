const path = require('node:path')
const paths = require('../store/paths')
const { readJson } = require('../store/jsonFile')
const { normalizeUsage } = require('../store/usageStore')
const { createGroupStore, referenceEntry } = require('../store/groups')
const { RUN, SESSION, matches, invalid, names, storagePath, targetIdentity } = require('../store/groups/layout')
const { started, deliverySource } = require('../store/groups/turns')
const { measured, pairKey, tokenKeys } = require('./aggregateUsage')

const unavailable = () => Object.assign(new Error('Usage source not found in workspace'), { status: 404 })
const label = value => matches(value, /^[A-Za-z0-9_][A-Za-z0-9_.:+@-]{0,191}$/) ? value : null
const time = value => measured(value) ? value : null
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null

// The historic normalizer fills absent fields with zero. Keep the original
// measurement mask and use inclusive input + output for derived totals.
const measuredUsage = (raw, provider) => {
  const normalized = normalizeUsage(raw, provider)
  const usage = {}
  for (const key of tokenKeys) {
    const snake = key.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase())
    const present = raw?.[key + 'Tokens'] ?? raw?.[snake + '_tokens'] ?? raw?.[key]
    usage[key] = count(present) == null ? null : count(normalized[key])
  }
  if (provider === 'cursor' || usage.total == null) {
    usage.total = usage.input == null || usage.output == null ? null : usage.input + usage.output
  }
  return usage
}

// A request owns one authorized workspace. Avoid global locators, recovery
// readers and outbox replay, including when a member has disappeared.
const createUsageSource = (workspaceId, writeDir) => {
  const store = createGroupStore(workspaceId, writeDir)
  const read = file => readJson(storagePath(writeDir, file))
  const workspace = read(paths.workspaceFile(workspaceId, writeDir))
  if (workspace?.id !== workspaceId || workspace.deleted) throw unavailable()
  const sessions = new Map()
  const contributions = new Set()

  const snapshot = target => {
    const owner = targetIdentity(workspaceId, target)
    if (owner.type === 'session' || target.runId != null) throw invalid('Expected a group')
    const handle = store.group(owner.type, owner.id)
    const state = handle.read()
    if (!state) throw unavailable()
    const warnings = []
    const references = []
    const pairs = []
    for (const record of handle.listReferences(undefined, () => warnings.push({ code: 'invalid_reference' }))) {
      const child = targetIdentity(workspaceId, record.target)
      for (const input of record.entries) {
        const entry = referenceEntry({ workspaceId, ...owner }, child, input)
        references.push({ target: child, ...entry })
        if (child.type !== 'session' || entry.kind !== 'contribution') continue
        const pair = { sessionId: child.id, runId: entry.runId, role: entry.role || null }
        contributions.add(pairKey(pair))
        pairs.push(pair)
      }
    }
    try {
      const receipt = read(path.join(path.dirname(handle.dataFile()), 'conversion.json'))
      if (receipt?.workspaceId === workspaceId && receipt.id === owner.id && receipt.type === owner.type) {
        for (const gap of receipt.gaps) warnings.push({ code: label(gap.code) || 'conversion_gap' })
      }
    } catch { warnings.push({ code: 'invalid_conversion_receipt' }) }
    const group = {
      workspaceId, ...owner, mode: label(state.mode) || owner.type,
      plugin: state.plugin ? { id: label(state.plugin.id), version: label(state.plugin.version), sdkVersion: count(state.plugin.sdkVersion) } : null,
      status: label(state.status || state.state), startedAt: time(state.startedAt ?? state.createdAt),
      endedAt: time(state.endedAt ?? state.finishedAt), references, pairs, warnings,
    }
    return { group, state }
  }

  const member = sessionId => {
    if (!matches(sessionId, SESSION)) throw invalid('Invalid session id')
    if (sessions.has(sessionId)) return sessions.get(sessionId)
    const file = (...parts) => storagePath(writeDir, path.join(paths.sessionsDir(workspaceId, writeDir), sessionId, ...parts))
    const session = readJson(file('session.json'))
    if (!session) return null
    if (session.id !== sessionId || session.workspaceId !== workspaceId) throw unavailable()
    const metadata = {
      workspaceId, sessionId, status: label(session.status), provider: label(session.provider),
      model: label(session.model), mode: label(session.mode), childKind: label(session.childKind),
    }
    const turns = new Map()
    const load = runId => {
      if (!matches(runId, RUN)) throw invalid('Invalid turn id')
      if (turns.has(runId)) return turns.get(runId)
      const run = readJson(file('runs', runId + '.json'))
      if (!run) return null
      const event = run.lifecycleEvents?.find(item => item.type === 'started')?.event
      if (run.id !== runId || run.sessionId !== sessionId || (run.workspaceId != null && run.workspaceId !== workspaceId) ||
          (event && (event.runId !== runId || event.sessionId !== sessionId ||
            (event.workspaceId != null && event.workspaceId !== workspaceId) || (event.mode && event.mode !== run.mode)))) throw unavailable()
      const parentSessionId = run.parentSessionId || event?.parentSessionId
      const parentRunId = run.parentRunId || event?.parentRunId ||
        (parentSessionId === session.parentSessionId ? session.parentRunId : null)
      const turn = {
        sessionId, runId, parentSessionId: matches(parentSessionId, SESSION) ? parentSessionId : null,
        parentRunId: matches(parentRunId, RUN) ? parentRunId : null,
        provider: label(event?.provider || run.provider || session.provider),
        model: label(event?.model || run.model || session.model), mode: label(run.mode), status: label(run.status),
        plugin: run.plugin == null ? null : {
          id: run.plugin.id, base: run.plugin.base, manifest: run.plugin.manifest,
        },
        startedAt: time(run.startedAt), endedAt: time(run.endedAt), durationMs: time(run.durationMs),
        childKind: label(event?.childKind || run.childKind || session.childKind),
        workflow: Boolean(run.workflow || session.childKind === 'workflow' || event?.childKind === 'workflow'),
        excluded: Boolean(run.inherited || run.localCommand || session.childKind === 'fork' || run.childKind === 'fork' ||
          event?.childKind === 'fork' || (run.lifecycleEvents?.length && !event)),
        detached: Boolean(session.delegationDetached && !session.delegationDetached.runIds?.includes(runId)),
        launched: Boolean(started(run) || run.receiptRecovered),
        continuationOf: deliverySource(run), delivery: Boolean(run.delegationDelivery),
        usage: run.usage,
      }
      turns.set(runId, turn)
      return turn
    }
    let deliveries
    const continuations = (turn, warn) => {
      if (!deliveries) {
        deliveries = new Map()
        for (const name of names(file('runs'))) {
          if (!name.endsWith('.json') || !RUN.test(name.slice(0, -5))) continue
          let child
          try { child = load(name.slice(0, -5)) }
          catch {
            warn('invalid_history', turn)
            continue
          }
          if (!child?.continuationOf || child.excluded || !child.launched) continue
          if (!deliveries.has(child.continuationOf)) deliveries.set(child.continuationOf, [])
          deliveries.get(child.continuationOf).push(child)
        }
      }
      return (deliveries.get(turn.runId) || []).filter(child => child.mode === turn.mode)
    }
    const launches = runId => {
      const state = readJson(file('delegation', runId + '.json'))
      if (!state) return []
      if ((state.sessionId && state.sessionId !== sessionId) || (state.runId && state.runId !== runId)) throw unavailable()
      return Object.values(state.children || {}).filter(child => matches(child?.sessionId, SESSION) && matches(child.runId, RUN) &&
        (!child.parentSessionId || child.parentSessionId === sessionId) && (!child.parentRunId || child.parentRunId === runId))
        .map(({ sessionId, runId, childKind }) => ({ sessionId, runId, childKind }))
    }
    const usage = (runId, turn, warn) => {
      let saved
      try {
        saved = readJson(file('usage', runId + '.json'))
        if (saved && (saved.runId !== runId || (saved.sessionId != null && saved.sessionId !== sessionId) ||
            (saved.workspaceId != null && saved.workspaceId !== workspaceId) || saved.inherited)) throw unavailable()
      } catch {
        warn('invalid_usage', { sessionId, runId })
        saved = null
      }
      return {
        recorded: Boolean(saved),
        usage: measuredUsage(saved ? saved.usage : turn?.usage, turn?.provider || metadata.provider),
        durationMs: time(saved?.durationMs) ?? turn?.durationMs ?? null,
      }
    }
    const result = { metadata, load, continuations, launches, usage }
    sessions.set(sessionId, result)
    return result
  }

  const session = sessionId => {
    const source = member(sessionId)
    if (!source) throw unavailable()
    return { ...source.metadata }
  }
  return { group: target => snapshot(target).group, snapshot, session, member, contributions, relationships: store.relationships }
}

module.exports = { createUsageSource, measuredUsage, unavailable }
