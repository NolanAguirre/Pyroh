const executions = require('./epicExecutionStore')
const { UUID, SESSION, RUN, matches } = require('../store/groups/layout')

const inProgress = title => /^(in progress|doing|working)$/i.test(title.trim())
const done = title => /^(done|complete|completed|finished)$/i.test(title.trim())
const active = job => ['launching', 'running'].includes(job.state)
const competing = execution => ['staged', 'running', 'paused'].includes(execution.state) || Object.values(execution.jobs).some(active)
const historyFor = (epicId, workspaceId, boardId) => executions.list(workspaceId)
  .filter(item => item.ready.epicId === epicId &&
    (!boardId || item.ready.boardId === boardId))
  .sort((left, right) => right.createdAt - left.createdAt)

// Jobs, not the original READY dispositions, record the outcome of launched work.
// A later excluded or dependency-blocked plan cannot erase a worker's result.
const priorWork = (history, id, workspaceId) => {
  const records = history.filter(item => item.jobs[id] && item.state !== 'staged' &&
    !(item.state === 'cancelled' && !Object.keys(item.boardReceipts).length && !item.jobs[id].attempts.length))
  const outcomes = records.filter(item => item.jobs[id].state === 'completed')
  const completed = outcomes.find(item => item.jobs[id].handoff?.outcome === 'completed') ||
    outcomes.find(item => item.jobs[id].handoff) || outcomes[0]
  const longest = records.reduce((best, item) => !best || item.jobs[id].attempts.length > best.jobs[id].attempts.length ? item : best, null)
  const attempts = (longest?.jobs[id].attempts || []).map(attempt => {
    const owner = records.find(item => item.id === attempt.executionId)
    if (!owner) return attempt
    const target = attempt.workspaceId ?? owner.jobs[id].workspaceId ?? owner.workspaceId
    const original = { ...attempt, workspaceId: target }
    if (!workspaceId) return original
    // Shared boards can carry attempts across both execution and worker workspaces.
    if (owner.workspaceId !== workspaceId || target !== workspaceId) original.outsideWorkspace = true
    else delete original.outsideWorkspace
    return original
  })
  const attempt = attempts.at(-1)
  const origin = records.find(item => item.id === attempt?.executionId) || longest
  const priorTicket = origin?.plan.tickets.find(ticket => ticket.id === id)
  const outcome = completed?.jobs[id]
  const handoff = outcome?.handoff || outcome?.attempts.at(-1)?.handoff
  const handoffWorkspaceId = outcome?.handoffWorkspaceId ?? outcome?.workspaceId ?? completed?.workspaceId
  return { completed: Boolean(completed), handoff, handoffWorkspaceId, attempts, priorTicket, previous: records[0]?.jobs[id],
    blocker: origin?.jobs[id], executionId: completed?.id || origin?.id }
}

// The Kanban action supplies the exact epic ID. Give the preparer a bounded
// index to reconcile with the full saved plans and ticket comments.
const contextFor = (workspaceId, epicId) => {
  const history = historyFor(epicId, workspaceId)
  const busy = history.find(competing)
  if (busy) throw Object.assign(new Error(`Epic execution ${busy.id} is ${busy.state}. Open its status before preparing again.`), { status: 409 })
  if (!history.length) return null
  const tickets = []
  let remaining = 48000
  for (const id of new Set(history.flatMap(item => Object.keys(item.jobs)))) {
    const work = priorWork(history, id)
    if (!work.previous) continue
    const attempt = work.attempts.at(-1)
    const row = { id, workspaceId: work.handoffWorkspaceId ?? work.previous.workspaceId ?? workspaceId,
      state: work.completed ? 'completed' : work.previous.state, attempts: work.attempts.length,
      lastWorkerWorkspaceId: attempt?.workspaceId,
      lastWorker: attempt?.sessionId, settled: attempt ? Boolean(attempt.settledAt) : undefined,
      reason: (attempt?.reason || work.previous.reason)?.slice(0, 600), retryable: attempt?.handoff?.retryable,
      workerReview: !work.completed && attempt?.review ? { decision: attempt.review.decision, councilId: attempt.review.councilId,
        recommendation: attempt.review.recommendation?.slice(0, 1000), reason: attempt.review.reason?.slice(0, 600) } : undefined,
      blocker: !work.completed && attempt ? (attempt.handoff?.handoff || attempt.handoff?.summary)?.slice(0, 1200) : undefined,
      question: attempt?.handoff?.question?.slice(0, 600) }
    remaining -= JSON.stringify(row).length
    if (remaining < 0) break
    tickets.push(row)
  }
  return { executionId: history[0].id, state: history[0].state, truncated: remaining < 0, tickets }
}

const retryBlocker = (ticket, work, attempts) => {
  const last = attempts.at(-1)
  if (!last) return
  const result = last.handoff
  const reason = result?.question || last.reason || work.blocker?.reason || result?.handoff || result?.summary
  if (attempts.length >= 2) return `Both permitted ticket attempts were used. ${reason || ''}`.trim()
  if (result?.outcome === 'incomplete' && result.retryable && !result.question && !result.deviations?.length) return
  if (['error', 'interrupted', 'disconnected'].includes(last.runStatus) && !result?.outcome) return
  const fix = ticket.retryResolution
  if (fix?.attempt === last.number) {
    if (fix.kind === 'prerequisite' && ticket.dependencies.includes(fix.prerequisiteId) &&
        !work.priorTicket?.dependencies.includes(fix.prerequisiteId)) return
    if (fix.kind === 'resolved') return
    const prior = work.priorTicket
    if (fix.kind === 'revised' && prior && ['description', 'acceptanceCriteria', 'constraints', 'ownedPaths', 'excludedPaths', 'exclusive']
      .some(key => JSON.stringify(prior[key]) !== JSON.stringify(ticket[key]))) return
  }
  return `Resolve the blocker from attempt ${last.number} before retrying. ${reason || 'Inspect the previous worker handoff.'}`
}

const priorAttempt = attempt => {
  const missing = []
  if (!matches(attempt.executionId, UUID)) missing.push('executionId')
  if (!matches(attempt.sessionId, SESSION)) missing.push('sessionId')
  if (!matches(attempt.runId, RUN)) missing.push('runId')
  return { ...attempt, prior: true, ...(missing.length ? { missingIdentity: missing } : {}) }
}

const reconcileTicket = (ticket, column, work, legacy) => {
  const attempts = work.attempts.map(priorAttempt)
  while (attempts.length < legacy.attempts) {
    attempts.push(priorAttempt({ number: attempts.length + 1, executionId: 'legacy', settledAt: Date.now(),
      reason: 'Earlier worker attempt', handoff: { summary: legacy.partial } }))
  }
  const prepared = ticket.disposition === 'completed'
  if (prepared || work.completed || done(column.title) || legacy.completed) {
    const saved = work.handoff || legacy.completed
    const prior = typeof saved === 'string' ? { summary: saved } : saved
    const summary = prior?.handoff || prior?.summary || (prepared ? ticket.handoff.trim() : '')
    const reason = work.completed ? `Completed in execution ${work.executionId}.`
      : legacy.completed ? 'Completed by a prior worker.' : prepared ? ticket.reason : `Already in ${column.title}.`
    ticket.disposition = 'completed'
    delete ticket.blockedReason
    delete ticket.retryResolution
    ticket.reason = reason
    ticket.handoff = summary
    const handoff = prior?.handoff || prior?.summary ? prior : summary ? { summary, prepared: true } : null
    return { state: 'completed', attempts, reason, handoff,
      handoffWorkspaceId: work.handoffWorkspaceId ?? legacy.completedWorkspaceId }
  }
  if (ticket.disposition === 'included' && work.previous?.state === 'excluded') {
    ticket.disposition = 'excluded'
    delete ticket.blockedReason
    delete ticket.retryResolution
    ticket.reason = work.previous.reason || 'Excluded from the previous scope.'
  }
  if (ticket.disposition === 'excluded') return { state: 'excluded', attempts, reason: ticket.reason, handoff: null }
  const stale = inProgress(column.title)
  const unresolved = stale && !attempts.at(-1)?.settledAt && !work.previous?.stoppedBeforeLaunch
  const reason = ticket.blockedReason || (unresolved && 'In progress without a confirmed terminal worker. Identify the owner and resolve partial work first.') ||
    (!stale && !/^to\s*do$/i.test(column.title.trim()) && `Card is in ${column.title}. Confirm it is ready for work in To do.`) ||
    retryBlocker(ticket, work, attempts)
  return { state: reason ? 'blocked' : 'pending', attempts, reason: reason || ticket.reason, handoff: null }
}

module.exports = { active, competing, historyFor, priorWork, contextFor, reconcileTicket, retryBlocker, inProgress, done }
