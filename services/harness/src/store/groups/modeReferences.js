const { createGroupStore, referenceEntry } = require('./index')
const { UUID, SESSION, RUN, matches } = require('./layout')
const { sessionTurns, started, turnChain, deliverySource } = require('./turns')

// A scoped writer can be replayed under the group lock, including on a
// staging group during conversion. Never remove a previously attributed turn.
const writer = (locked, run, type, writeDir, sessionId) => {
  const owner = { type, workspaceId: run.workspaceId, id: run.id.toLowerCase() }
  const records = new Map()
  const add = (target, entry) => {
    const key = target.type + ':' + target.id
    if (!records.has(key)) records.set(key, [...(locked.readReference(target)?.entries || [])])
    const entries = records.get(key)
    const next = referenceEntry(owner, target, entry)
    const sameRole = prior => ['role', 'phase', 'memberId', 'cycle', 'attempt', 'round', 'continuationOf', 'ticketId', 'executionId', 'epicId']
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
    const turns = histories.get(id)
    const chain = fields.role === 'worker' ? turns.filter(turn => turn.id === runId) : turnChain(turns, runId)
    if (!chain.length) return add(target, { ...fields, kind: 'reservation', runId })
    for (const turn of chain) {
      add(target, {
        ...fields, kind: started(turn) || (type === 'epic' && turn.receiptRecovered) ? 'contribution' : 'reservation', runId: turn.id,
        ...(turn.id !== runId ? { continuationOf: runId } : {}),
      })
    }
    return chain[0]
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

// Keep only relationship and outcome data in execution state. A reused
// question can point back to a different preparation than this execution's.
const epicReviewLinks = (run, epicId) => (run?.epicReviews || [])
  .filter(review => review.epicId === epicId)
  .map(review => ({
    ids: [...new Set(review.ids)].sort(), councilId: review.councilId || null, decision: review.decision,
    sessionId: review.sessionId || run.sessionId, runId: review.runId || run.id,
  }))

const epicReferences = (locked, execution, writeDir, { previous, sessionId } = {}) => {
  const refs = writer(locked, execution, 'epic', writeDir, sessionId)
  const { epicId } = execution.ready
  const scope = { executionId: execution.id, epicId }
  // The preparation and inherited history are fixed once staging finishes.
  // Omitting previous replays the full set for adoption or receipt recovery.
  const full = !previous || previous.state === 'staged'
  if (full && (!sessionId || sessionId === execution.sourceSessionId)) {
    const preparation = refs.session(execution.sourceSessionId, execution.sourceRunId, { ...scope, role: 'preparation' })
    if (!sessionId) {
      const reviews = execution.blockerReviews || epicReviewLinks(preparation, epicId)
      for (const review of reviews) {
        if (!matches(review.councilId, UUID)) continue
        for (const id of review.ids) {
          if (!matches(id, UUID)) continue
          refs.add({ type: 'council', id: review.councilId.toLowerCase() }, {
            ...scope, kind: 'contribution', role: 'blocker_review', ...(id === epicId ? {} : { ticketId: id }),
          })
        }
      }
    }
  }
  for (const [ticketId, job] of Object.entries(execution.jobs)) {
    for (const attempt of job.attempts) {
      if (sessionId && attempt.sessionId !== sessionId) continue
      const fields = { epicId, ticketId, attempt: attempt.number, role: 'worker' }
      const hasSession = matches(attempt.sessionId, SESSION)
      const hasRun = matches(attempt.runId, RUN)
      if (attempt.prior || attempt.executionId !== execution.id) {
        if (!full || sessionId || attempt.outsideWorkspace) continue
        const prior = { ...fields, kind: 'prior' }
        if (matches(attempt.executionId, UUID) && attempt.executionId !== execution.id) {
          prior.executionId = attempt.executionId
          refs.add({ type: 'epic', id: attempt.executionId.toLowerCase() }, prior)
        }
        if (hasSession) refs.add({ type: 'session', id: attempt.sessionId }, {
          ...prior, ...(hasRun ? { runId: attempt.runId } : {}),
        })
        continue
      }
      if (!hasSession) continue
      if (!full && attempt.settledAt && previous.jobs[ticketId]?.attempts.some(item =>
        item.settledAt && item.sessionId === attempt.sessionId && item.runId === attempt.runId)) continue
      fields.executionId = execution.id
      if (hasRun && attempt.launched) {
        refs.add({ type: 'session', id: attempt.sessionId }, { ...fields, kind: 'contribution', runId: attempt.runId })
      } else {
        refs.session(attempt.sessionId, hasRun ? attempt.runId : null, fields)
      }
    }
  }
}

// The coordinator can be asleep or stopping while a daemon starts. Use the
// index only to locate candidate groups, then replay the authoritative state.
const recordTurn = (turn, writeDir) => {
  if (!['ask', 'agent', 'epic'].includes(turn.mode) || turn.inherited || turn.localCommand || turn.workflow) return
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
    const reconcile = parent.type === 'vision' ? visionReferences : parent.type === 'council' ? councilReferences
      : parent.type === 'epic' ? epicReferences : null
    if (!reconcile) continue
    seen.add(key)
    groups.group(parent.type, parent.id).withLock(locked => {
      const run = locked.read()
      if (run) reconcile(locked, run, writeDir, { sessionId })
    })
  }
}

module.exports = { councilReferences, visionReferences, epicReferences, epicReviewLinks, recordTurn }
