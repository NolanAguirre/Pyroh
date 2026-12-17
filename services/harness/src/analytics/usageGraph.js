const { invalid, matches, RUN, SESSION } = require('../store/groups/layout')
const { pairKey } = require('./aggregateUsage')
const { unavailable } = require('./usageSource')

const MAX_TURNS = 5000
const MAX_DEPTH = 32

// A launch receipt identifies the original delegated turn. Older histories
// may have only indexed lineage. Never adopt every run from a child session.
const delegated = (source, index, member, parent, includeWorkflow, warn) => {
  const candidates = new Map()
  const accept = kind => kind === 'delegation' || (includeWorkflow && kind === 'workflow')
  const add = (sessionId, runId, kind, receipt) => {
    if (!accept(kind)) return
    if (!candidates.has(sessionId)) candidates.set(sessionId, { ids: new Set(), kind })
    const child = candidates.get(sessionId)
    if (runId) child.ids.add(runId)
    if (receipt) child.launch = runId
  }
  try {
    for (const child of member.launches(parent.runId)) add(child.sessionId, child.runId, child.childKind || 'delegation', true)
  } catch { warn('invalid_launch_history', parent) }
  if (index) {
    try {
      const result = index.members({ type: 'session', id: parent.sessionId, runId: parent.runId })
      if (result.truncated) warn('edge_limit', parent)
      for (const { child, entry } of result.edges) {
        if (entry.kind !== 'lineage' || entry.detached || entry.localCommand || child.type !== 'session') continue
        add(child.id, child.runId, entry.childKind, false)
      }
    } catch { warn('invalid_lineage', parent) }
  }
  const children = []
  for (const [sessionId, { launch, ids, kind }] of candidates) {
    let first
    try {
      const child = source.member(sessionId)
      if (!child || !ids.size) {
        warn('missing_child_history', parent)
        continue
      }
      for (const runId of launch ? [launch] : ids) {
        const turn = child.load(runId)
        if (!turn) {
          warn('missing_child_turn', { sessionId, runId })
          continue
        }
        if (turn.excluded || turn.detached || turn.delivery || (turn.workflow && !includeWorkflow)) continue
        if (turn.parentSessionId !== parent.sessionId || turn.parentRunId !== parent.runId ||
            (turn.childKind && turn.childKind !== kind)) {
          warn('unconfirmed_lineage', parent)
          continue
        }
        if (!first || turn.startedAt < first.startedAt) first = turn
      }
      if (first?.launched) children.push({ turn: first, member: child, role: kind })
      else if (first) warn('unconfirmed_start', first)
    } catch { warn('invalid_child_history', parent) }
  }
  return children
}

const selectTurns = (workspaceId, source, pairs, { expand, includeWorkflow, warn }) => {
  if (!Array.isArray(pairs) || pairs.length > MAX_TURNS) throw invalid('Invalid turn batch')
  const selected = new Map()
  const queue = []
  const add = (pair, member, turn, role, kind, depth) => {
    const key = pairKey(pair)
    const existing = selected.get(key)
    if (existing) {
      if (role) existing.roles.add(role)
      return
    }
    if (selected.size >= MAX_TURNS || depth > MAX_DEPTH) {
      warn(depth > MAX_DEPTH ? 'depth_limit' : 'turn_limit', pair)
      return
    }
    const local = member?.usage(pair.runId, turn, warn)
    if (!turn && !local?.recorded && !source.contributions.has(key)) throw unavailable()
    const item = { sessionId: pair.sessionId, runId: pair.runId, member, turn, local, roles: new Set(role ? [role] : []), kind, depth }
    selected.set(key, item)
    if (expand && turn) queue.push(item)
  }
  for (const pair of pairs) {
    if (!matches(pair?.sessionId, SESSION) || !matches(pair.runId, RUN) ||
        (pair.workspaceId !== undefined && pair.workspaceId !== workspaceId) ||
        (pair.role != null && !matches(pair.role, /^[A-Za-z0-9_-]{1,128}$/))) throw invalid('Invalid usage turn')
    let member
    let turn
    try {
      member = source.member(pair.sessionId)
      turn = member?.load(pair.runId)
    } catch {
      if (!source.contributions.has(pairKey(pair))) throw unavailable()
      warn('invalid_history', pair)
      member = null
    }
    if (turn?.excluded || (turn?.workflow && !includeWorkflow)) {
      warn('excluded_turn', pair)
      continue
    }
    if (!turn) warn(member ? 'missing_turn' : 'missing_session', pair)
    add(pair, member, turn, pair.role, 'direct', 0)
  }

  const visit = index => {
    if (index?.failures) warn('incomplete_index')
    if (index?.active) warn('pending_update')
    for (const { member, turn, kind, roles, depth } of queue) {
      if (turn.launched) {
        try {
          for (const next of member.continuations(turn, warn)) {
            if ((next.workflow && !includeWorkflow) || (kind === 'delegated' && next.detached)) continue
            if (next.parentSessionId !== turn.parentSessionId || next.parentRunId !== turn.parentRunId) continue
            for (const role of roles.size ? roles : [null]) add(next, member, next, role, kind, depth + 1)
          }
        } catch { warn('invalid_delivery_history', turn) }
      }
      for (const child of delegated(source, index, member, turn, includeWorkflow, warn)) {
        add(child.turn, child.member, child.turn, child.role, 'delegated', depth + 1)
      }
    }
  }
  if (queue.length) {
    try { source.relationships.readLineage(visit) }
    catch {
      warn('index_unavailable')
      visit(null)
    }
  }
  return [...selected.values()]
}

module.exports = { selectTurns }
