const { createGroupStore, referenceEntry } = require('./index')
const { sessionTurns, started, turnChain, deliverySource } = require('./turns')

// A scoped writer can be replayed under the group lock, including on a
// staging group during conversion. Never remove a previously attributed turn.
const writer = (locked, run, type, writeDir, sessionId) => {
  const owner = { type, workspaceId: run.workspaceId, id: run.id }
  const records = new Map()
  const add = (target, entry) => {
    const key = target.type + ':' + target.id
    if (!records.has(key)) records.set(key, [...(locked.readReference(target)?.entries || [])])
    const entries = records.get(key)
    const next = referenceEntry(owner, target, entry)
    const sameRole = prior => ['role', 'phase', 'memberId', 'cycle', 'attempt', 'round', 'continuationOf']
      .every(field => prior[field] === entry[field])
    if (entry.kind === 'reservation' && entries.some(prior => prior.kind === 'contribution' &&
        (!entry.runId || entry.runId === prior.runId) && sameRole(prior))) return
    if (!entries.some(existing => existing.key === next.key)) {
      entries.push(locked.addReference(target, next))
    }
    if (entry.kind === 'navigation') return
    for (const prior of entries) {
      if (prior.kind !== 'reservation' || prior.key === next.key ||
          (prior.runId && prior.runId !== entry.runId)) continue
      if (sameRole(prior)) locked.removeReference(target, prior.key)
    }
  }
  const source = id => {
    if (id && !sessionId) add({ type: 'session', id }, { kind: 'navigation', role: 'source' })
  }
  const histories = new Map()
  const session = (id, runId, fields) => {
    if (!id || (sessionId && id !== sessionId)) return
    const target = { type: 'session', id }
    if (!runId) return add(target, { ...fields, kind: 'reservation' })
    if (!histories.has(id)) histories.set(id, sessionTurns(run.workspaceId, id, writeDir))
    const chain = turnChain(histories.get(id), runId)
    if (!chain.length) return add(target, { ...fields, kind: 'reservation', runId })
    for (const turn of chain) {
      add(target, {
        ...fields, kind: started(turn) ? 'contribution' : 'reservation', runId: turn.id,
        ...(turn.id !== runId ? { continuationOf: runId } : {}),
      })
    }
  }
  return { source, session, add }
}

const councilReferences = (locked, run, writeDir, { sessionId } = {}) => {
  const refs = writer(locked, run, 'council', writeDir, sessionId)
  refs.source(run.sidebarOrigin?.sessionId)
  for (const member of run.members || []) {
    if (!member.sessionId || (sessionId && member.sessionId !== sessionId)) continue
    const seen = new Set()
    const record = (runId, phase, round) => {
      if (runId && seen.has(runId)) return
      if (runId) seen.add(runId)
      refs.session(member.sessionId, runId, { role: 'member', memberId: member.id, phase, round })
    }
    for (const turn of member.turns || []) {
      const [phase, number] = turn.phase.split('_')
      record(turn.runId, phase, Number(number || 1))
    }
    for (const round of run.rounds || []) {
      if (round.proposal?.proposerId === member.id && round.proposal.runId) {
        record(round.proposal.runId, 'proposal', round.number)
      }
      for (const ballot of round.ballots || []) {
        if (ballot.memberId === member.id && ballot.runId && (!ballot.sessionId || ballot.sessionId === member.sessionId)) {
          record(ballot.runId, 'ballot', round.number)
        }
      }
    }
    if (!member.turns?.length && !seen.size) record(null, 'answer', 1)
  }
}

const visionReferences = (locked, run, writeDir, { previous, sessionId } = {}) => {
  const refs = writer(locked, run, 'vision', writeDir, sessionId)
  refs.source(run.sourceSessionId)
  // Completed cycles are immutable. Replay every attempt on adoption and
  // conversion, and the open attempt on routine coordinator saves.
  const cycles = run.cycles || []
  const incremental = !sessionId && previous?.owner?.token && previous.owner.token === run.owner?.token &&
    previous.status === 'running' && run.status === 'running'
  for (const cycle of incremental ? cycles.slice(-1) : cycles) {
    const scope = { cycle: cycle.number, attempt: cycle.attempt || 1 }
    for (const summary of cycle.summaries || []) {
      refs.session(summary.sessionId, summary.runId, { ...scope, role: 'summarizer', phase: 'summary', memberId: summary.memberId })
    }
    const id = cycle.council?.runId
    if (id && !sessionId) {
      const launched = cycle.council.startedAt || cycle.council.rounds > 0 ||
        ['agreed', 'cannot_agree', 'human_required'].includes(cycle.council.status) ||
        createGroupStore(run.workspaceId, writeDir).group('council', id).read()
      refs.add({ type: 'council', id }, { ...scope, role: 'council', phase: 'deliberation', kind: launched ? 'contribution' : 'reservation' })
    }
    const implementation = cycle.implementation
    if (!implementation) continue
    refs.session(implementation.sessionId, implementation.runId, { ...scope, role: 'implementer', phase: 'implementation' })
    if (cycle.statusRefresh) {
      refs.session(implementation.sessionId, cycle.statusRefresh.runId, { ...scope, role: 'status_refresh', phase: 'status' })
    }
  }
}

// The coordinator can be asleep or stopping while a daemon starts. Use the
// index only to locate candidate groups, then replay the authoritative state.
const recordTurn = (turn, writeDir) => {
  if (!['ask', 'agent'].includes(turn.mode) || turn.inherited || turn.localCommand || turn.workflow) return
  const event = turn.lifecycleEvents?.find(item => item.type === 'started')?.event
  if (!event?.workspaceId || event.scope === 'step' || event.parentRunId ||
      event.sessionId !== turn.sessionId || event.runId !== turn.id) return
  const groups = createGroupStore(event.workspaceId, writeDir)
  const sessionId = turn.sessionId
  const runId = deliverySource(turn) || turn.id
  const { paths } = groups.relationships.parents({ type: 'session', id: sessionId, runId })
  const seen = new Set()
  for (const [{ parent, entry }] of paths) {
    const key = parent.type + ':' + parent.id
    if (seen.has(key) || !['contribution', 'reservation'].includes(entry.kind)) continue
    const reconcile = parent.type === 'vision' ? visionReferences : parent.type === 'council' ? councilReferences : null
    if (!reconcile) continue
    seen.add(key)
    groups.group(parent.type, parent.id).withLock(locked => {
      const run = locked.read()
      if (run) reconcile(locked, run, writeDir, { sessionId })
    })
  }
}

module.exports = { councilReferences, visionReferences, recordTurn }
