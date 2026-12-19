const registry = require('../registry')
const { groupId, groupType, matches, RUN, SESSION } = require('../store/groups/layout')
const { createReportUsage, aggregateUsage } = require('./runUsage')
const { pairKey } = require('./aggregateUsage')
const { buildReport, freeze } = require('./reportResult')

const MAX_DEPTH = 8
const MAX_REPORTS = 256
const failures = {
  report_denied: 403,
  report_missing: 404,
  report_incompatible: 409,
  report_failed: 500,
  report_cycle: 409,
  report_limit: 409,
}

const failure = code => ({ code, status: failures[code] })

const allow = (resolved, id, provider) => {
  if (registry.decide(resolved, { kind: 'mode', id, provider }).effect !== 'allow') throw failure('report_denied')
}

// Runtime groups save a manifest. Turn modes save the mode descriptor on
// the original turn, even if the source session has since changed modes.
const authorize = (resolved, entry, group, state, savedTurn) => {
  const mode = entry.id
  const providers = new Set()
  if (state.provider) providers.add(state.provider)
  if (mode === 'council') {
    for (const session of [...(state.members || []), ...(state.reviewers || []), state.matcher]) {
      if (session?.provider) providers.add(session.provider)
    }
  }
  if (mode === 'vision' && state.implementer?.provider) providers.add(state.implementer.provider)
  const saved = []
  if (state.mode != null && state.mode !== mode) throw failure('report_incompatible')
  if (state.plugin != null) {
    if (state.plugin.base !== undefined) saved.push(state.plugin)
    else {
      const manifest = { ...state.plugin }
      if (mode === 'vision' && manifest.sdkVersion === undefined) manifest.sdkVersion = 1
      saved.push({ id: mode, base: entry.base, manifest })
    }
  }
  if (!entry.createRuntime && (state.sourceSessionId || state.sourceRunId)) {
    const { sourceSessionId, sourceRunId } = state
    let turn
    if (matches(sourceSessionId, SESSION) && matches(sourceRunId, RUN)) {
      try { turn = savedTurn(sourceSessionId, sourceRunId) }
      catch { throw failure('report_incompatible') }
    }
    if (!turn) group.warnings.push({ code: 'missing_source_turn' })
    else {
      if (turn.mode !== mode) throw failure('report_incompatible')
      if (turn.plugin) saved.push(turn.plugin)
      if (turn.provider) providers.add(turn.provider)
    }
  }
  for (const provider of providers) allow(resolved, mode, provider)
  for (const descriptor of saved) {
    if (descriptor.id !== mode) throw failure('report_incompatible')
    try { registry.assertCompatiblePlugin(descriptor, entry) }
    catch { throw failure('report_incompatible') }
  }
}

const scopedUsage = (reader, group, branches) => {
  const members = new Set(group.references.filter(ref => ref.target.type === 'session').map(ref => ref.target.id))
  const allowed = new Map()
  for (const pair of group.pairs) {
    const key = pairKey(pair)
    if (!allowed.has(key)) allowed.set(key, new Set())
    allowed.get(key).add(pair.role)
  }
  const scope = input => {
    const { sessionId, runId, role, workspaceId } = input
    if (!matches(sessionId, SESSION) || !matches(runId, RUN) ||
        (workspaceId !== undefined && workspaceId !== group.workspaceId)) throw failure('report_denied')
    const roles = allowed.get(pairKey({ sessionId, runId }))
    if (!roles || (role != null && !roles.has(role))) throw failure('report_denied')
    return { sessionId, runId, role }
  }
  const issue = async promise => {
    const branch = freeze(await promise)
    branches.add(branch)
    return branch
  }
  const batch = pairs => {
    if (!Array.isArray(pairs) || pairs.length > 5000) throw failure('report_limit')
    return Array.from(pairs, scope)
  }
  return {
    session: sessionId => {
      if (!members.has(sessionId)) throw failure('report_denied')
      return reader.session(sessionId)
    },
    usage: {
      turns: (pairs, options) => issue(reader.turns(batch(pairs), options)),
      expand: (pairs, options) => issue(reader.expand(batch(pairs), options)),
      descendants: (pair, options) => issue(reader.descendants(scope(pair), options)),
      groupUsage: options => issue(reader.expand(group.pairs, options).then(branch => aggregateUsage([branch], group))),
    },
  }
}

// Also check pending sibling dependencies. An ancestor stack alone can
// deadlock when concurrent children await each other's cached promises.
const reaches = (from, target, seen = new Set()) => {
  if (from === target) return true
  if (seen.has(from)) return false
  seen.add(from)
  for (const child of from.pending) if (reaches(child, target, seen)) return true
  return false
}

const getModeReport = async (workspace, mode, id) => {
  const root = { type: groupType(mode), id: groupId(id) }
  const { usage, snapshot, savedTurn } = createReportUsage(workspace.id)
  // A getModes closure must not capture the normal launch and control API.
  const resolved = registry.resolve(workspace, { harness: Object.freeze({ workspace: freeze({ ...workspace }) }) })
  const cache = new Map()

  const invoke = async (target, record, depth) => {
    const entry = resolved.modes.find(item => item.id === target.type)
    if (!entry) throw failure('report_missing')
    allow(resolved, entry.id)
    if (!entry.analytics) throw failure('report_missing')
    let data
    try { data = snapshot(target) }
    catch { throw failure('report_missing') }
    const { group, state } = data
    authorize(resolved, entry, group, state, savedTurn)
    const children = group.references.filter(ref => ref.kind === 'contribution' && ref.target.type !== 'session')
    const branches = new WeakSet()
    const inclusions = new WeakMap()
    const resolveReport = async (childMode, childId) => {
      let nested = null
      let inclusion
      try {
        const child = children.find(ref => ref.target.type === childMode && ref.target.id === groupId(childId))
        if (!child) throw failure('report_denied')
        nested = await resolve(child.target, record, depth + 1)
        inclusion = { report: nested.report }
      } catch (error) {
        const code = Object.hasOwn(failures, error?.code) ? error.code : 'report_failed'
        inclusion = { report: null, warning: { code } }
      }
      inclusions.set(inclusion, nested)
      return freeze(inclusion)
    }
    const { owner, request, ...savedState } = state
    const context = freeze({
      workspace: { id: workspace.id, name: workspace.name },
      mode: entry.id, group, state: savedState, resolveReport,
      ...scopedUsage(usage, group, branches),
    })
    try {
      const draft = await entry.analytics.report(context)
      return buildReport(draft, group, branches, inclusions)
    } catch { throw failure('report_failed') }
  }

  const resolve = async (target, parent, depth) => {
    if (depth > MAX_DEPTH) throw failure('report_limit')
    const key = target.type + ':' + target.id
    let record = cache.get(key)
    if (!record) {
      if (cache.size >= MAX_REPORTS) throw failure('report_limit')
      record = { pending: new Set() }
      cache.set(key, record)
      record.result = Promise.resolve().then(() => invoke(target, record, depth))
    }
    if (parent && reaches(record, parent)) throw failure('report_cycle')
    parent?.pending.add(record)
    try {
      const result = await record.result
      if (depth + result.height > MAX_DEPTH) throw failure('report_limit')
      return result
    } finally { parent?.pending.delete(record) }
  }

  return (await resolve(root, null, 0)).report
}

module.exports = { getModeReport }
