const fs = require('node:fs')
const config = require('../config')
const sessions = require('../store/sessionStore')
const sessionIndex = require('../store/sessionIndex')
const { epicReviewLinks } = require('../store/groups/modeReferences')
const executions = require('./epicExecutionStore')
const plans = require('./epicPlan')
const worker = require('./epicWorker')
const { blockerFor, fingerprint } = require('./epicWorkerReview')
const workspaces = require('./epicWorkspace')
const { bundledPluginDisabled } = require('../registry/sources')
const { loadWorkspace } = require('../store/workspaceStore')

const epicDisabled = workspaceId => workspaces.validId(workspaceId) &&
  bundledPluginDisabled(loadWorkspace(workspaceId, config.writeDir), 'epic')

const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }) }
const { active, competing, historyFor } = require('./epicContinuation')
const included = execution => execution.plan.tickets.filter(ticket => ticket.disposition === 'included')
const save = execution => executions.save(execution)
const canonicalCwd = cwd => fs.realpathSync(cwd)
const sharedCwd = (left, right) => left === right || left === '/' || right === '/' || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
const board = () => require('./epicBoard')
const busyStatuses = ['running', 'awaiting_input', 'subagent']
const waitingForCheckout = 'Waiting for other active sessions in this shared working directory.'
const waitingSessions = execution => execution.waitingForSessionIds ?? (execution.waitingForSessionId ? [execution.waitingForSessionId] : [])
const workerSessionId = session => {
  if (session.epicJob) return session.id
  if (session.childKind !== 'delegation' || session.delegationDetached) return null
  return session.rootSessionId
}
let pumping = null
let pending = false
let retry = null
let backoff = 100

const checkPlacement = (execution, ticket) => {
  const job = execution.jobs[ticket.id]
  try {
    const workspaceId = ticket.workspaceId ?? execution.workspaceId
    if (workspaceId !== (job.workspaceId ?? execution.workspaceId) ||
        workspaces.resolve(workspaceId).cwd !== (job.cwd ?? execution.cwd)) {
      fail(`Workspace changed for ticket ${ticket.id}. Prepare again before launching work.`)
    }
    worker.ownership(job.cwd ?? execution.cwd, ticket)
  } catch (error) {
    throw Object.assign(error, { stale: true })
  }
}

// The plugin stages the plan before daemon finalization. No job starts until
// that exact preparation run has a durable successful completion record.
const prepare = async (sessionId, runId, ready) => {
  plans.validateReady(sessionId, ready)
  return executions.withLock(async () => {
    const source = sessions.loadSession(sessionId, config.writeDir)
    if (epicDisabled(source?.workspaceId)) fail('Epic is disabled in this workspace', 403)
    const existing = executions.get(ready.preparationCommentId)
    if (existing) {
      if (existing.sourceSessionId !== sessionId || existing.sourceRunId !== runId || JSON.stringify(existing.ready) !== JSON.stringify(ready)) fail('Epic preparation receipt identity conflict')
      executions.replay(existing)
      const run = sessions.loadRun(sessionId, runId, config.writeDir)
      if (run && !run.epicExecutionId) sessions.updateRun(sessionId, runId, { epicExecutionId: existing.id }, config.writeDir)
      return existing
    }
    const run = sessions.loadRun(sessionId, runId, config.writeDir)
    if (!source || !run || run.mode !== 'epic' || source.epicJob || source.parentRunId || source.stopRequestedAt ||
        (run.endedAt && run.status !== 'completed')) fail('Epic preparation requires its original successful preparation run')
    const history = historyFor(ready.epicId, null, ready.boardId)
    const busy = history.find(competing)
    if (busy) fail(`Epic already has execution ${busy.id}. Pause points must be resumed on that execution.`)
    const prepared = await board().readPreparation(source, ready, history, run.epicReviews)
    // Also enforce holds during receipt recovery, before reserving any worker.
    for (const review of run.epicReviews || []) {
      if (review.epicId !== ready.epicId) fail('Blocker review belongs to a different epic')
      if (['resolve', 'answered'].includes(review.decision)) continue
      for (const id of review.ids) {
        if (id === ready.epicId || !['blocked', 'completed', 'excluded'].includes(prepared.jobs[id]?.state)) {
          fail(`Unresolved prior blocker must stay on hold: ${id}`)
        }
      }
    }
    const cwd = canonicalCwd(source.cwd)
    const placements = new Map()
    for (const ticket of prepared.plan.tickets) {
      const workspaceId = ticket.workspaceId ?? source.workspaceId
      if (!placements.has(workspaceId)) placements.set(workspaceId, workspaces.resolve(workspaceId))
      const target = placements.get(workspaceId)
      if (workspaceId === source.workspaceId && target.cwd !== cwd) fail('Preparation workspace changed')
      worker.ownership(target.cwd, ticket)
      Object.assign(prepared.jobs[ticket.id], target)
    }
    const execution = {
      version: 1, id: ready.preparationCommentId, workspaceId: source.workspaceId, cwd,
      sourceSessionId: sessionId, sourceRunId: runId, ready, plan: prepared.plan, snapshot: prepared.snapshot,
      target: require('./Harness').resolveNewChatTarget(source, { mode: 'agent' }),
      state: 'staged', createdAt: Date.now(), acknowledgedPauses: [], boardReceipts: {},
      jobs: prepared.jobs, blockerCards: prepared.blockerCards,
      blockerReviews: epicReviewLinks(run, ready.epicId),
    }
    save(execution)
    sessions.updateRun(sessionId, runId, { epicExecutionId: execution.id }, config.writeDir)
    return execution
  })
}

const settle = (execution, ticket, job, { run, cancelled, review }) => {
  const attempt = job.attempts.at(-1)
  if (attempt.settledAt) return
  attempt.finalRunId = run.id
  if (run.id === attempt.runId) worker.recordRun(attempt, run)
  else attempt.launched = true
  attempt.settledAt = Date.now()
  attempt.runStatus = run.status
  if (review) attempt.review = review
  let result
  try {
    if (execution.state === 'cancelled' || cancelled || run.status === 'cancelled') {
      job.state = 'paused'
      job.reason = 'Worker cancelled. Inspect partial work and prepare a new execution after resolving it.'
    } else {
      result = worker.parseResult(execution, ticket, job, run)
      attempt.handoff = result
      job.handoff = result
      if (result.outcome === 'completed') {
        job.state = 'completed'
        job.reason = null
      } else {
        job.state = worker.retryable(result) && job.attempts.length < 2 ? 'pending' : 'blocked'
        job.reason = blockerFor(result)
        // A steer or a subsequent delivery can supersede the reviewed handoff.
        if (review && review.decision !== 'resolve' && review.runId === run.id && review.fingerprint === fingerprint(run.result)) {
          job.reason = review.decision === 'escalate'
            ? [review.question, ...(review.options || []).map(option => `- ${option}`), review.reason].join('\n')
            : [review.reason, ...result.unfinished].join('\n').slice(0, 4000)
          attempt.openReview = true
        }
      }
    }
  } catch (error) {
    // An invalid success report is a decision boundary, not evidence of done.
    job.state = ['error', 'interrupted', 'disconnected'].includes(run.status) && job.attempts.length < 2 ? 'pending' : 'failed'
    job.reason = String(error.message || error).slice(0, 4000)
  }
  attempt.reason = job.reason
  if (!result) attempt.handoff = { summary: typeof run.result === 'string' ? run.result.slice(0, 6000) : '',
    unverified: ['Attempt did not produce an accepted completion. Inspect partial edits before any retry.'] }
  if (execution.state === 'running' && job.state === 'completed' && execution.plan.pauseAfter.includes(ticket.id) && !execution.acknowledgedPauses.includes(`after:${ticket.id}`)) {
    execution.state = 'paused'
    execution.pause = { key: `after:${ticket.id}`, reason: `User pause after ${ticket.title}` }
  }
  save(execution)
}

const reconcile = execution => {
  for (const ticket of included(execution)) {
    const job = execution.jobs[ticket.id]
    if (!active(job)) continue
    try {
      if (execution.state === 'cancelled') {
        const attempt = job.attempts.at(-1)
        if (!attempt.sessionId) {
          job.state = 'paused'
          job.reason = 'Cancelled before launch'
          save(execution)
          continue
        }
        const session = sessions.loadSession(attempt.sessionId, config.writeDir)
        if (session && !session.stopRequestedAt) require('./Harness').stop(session.id)
        if (!attempt.runId) {
          const run = sessions.listRuns(attempt.sessionId, config.writeDir)[0]
          if (!run) {
            job.state = 'paused'
            job.reason = 'Cancelled before launch'
            save(execution)
            continue
          }
          worker.recordRun(attempt, run)
        }
        job.state = 'running'
        save(execution)
      }
      if (job.state === 'launching') {
        const attempt = job.attempts.at(-1)
        const run = attempt.sessionId && sessions.listRuns(attempt.sessionId, config.writeDir)[0]
        if (!run) continue
        worker.recordRun(attempt, run)
        job.state = 'running'
        save(execution)
      }
      const observation = worker.reconcileRun(job.attempts.at(-1))
      if (observation.run) settle(execution, ticket, job, observation)
      else {
        const reason = observation.uncertain ? 'Launch outcome is uncertain. Ownership remains reserved. Inspect the linked session and launch receipt.'
          : observation.waiting ? 'Waiting for a user answer in the ticket session.'
          : observation.delegating ? 'Waiting for ticket subagents.' : null
        if (job.reason !== reason) {
          job.reason = reason
          save(execution)
        }
      }
    } catch (error) {
      // Preserve reservations on storage or launch ambiguity. Recovery can
      // later reconcile the same stable session without creating a replacement.
      job.reason = String(error.message || error).slice(0, 4000)
      save(execution)
    }
  }
}

const missingHandoffs = (execution, ticket) => ticket.dependencies.filter(id => {
  const job = execution.jobs[id]
  return job.state === 'completed' && !(job.handoff?.handoff || job.handoff?.summary)?.trim()
})

const eligible = execution => included(execution).filter(ticket => ['pending', 'launching'].includes(execution.jobs[ticket.id].state) &&
  ticket.dependencies.every(id => execution.jobs[id].state === 'completed') && !missingHandoffs(execution, ticket).length)

const finishState = execution => {
  if (execution.state !== 'running') return
  let changed = true
  while (changed) {
    changed = false
    for (const ticket of included(execution)) {
      const job = execution.jobs[ticket.id]
      const blockers = ticket.dependencies.filter(id => ['failed', 'blocked', 'paused', 'excluded'].includes(execution.jobs[id].state))
      const missing = missingHandoffs(execution, ticket)
      if (job.state === 'pending' && (blockers.length || missing.length)) {
        job.state = 'blocked'
        if (!missing.length) job.waitingOn = blockers
        job.reason = missing.length ? `Recover completion handoffs before continuing: ${missing.join(', ')}`
          : `Unfinished dependencies: ${blockers.join(', ')}`
        changed = true
      }
    }
  }
  const jobs = included(execution).map(ticket => execution.jobs[ticket.id])
  if (jobs.some(active) || jobs.some(job => job.state === 'pending')) return
  execution.state = jobs.every(job => job.state === 'completed')
    ? execution.plan.tickets.filter(ticket => !ticket.external).every(ticket => execution.jobs[ticket.id].state === 'completed')
      ? 'completed' : 'scope_completed'
    : 'blocked'
  execution.finishedAt = Date.now()
  save(execution)
}

const reserve = (execution, ticket, comments) => {
  const job = execution.jobs[ticket.id]
  if (job.attempts.length >= 2) {
    job.state = 'failed'
    job.reason = 'Both permitted attempts have been used.'
    save(execution)
    return
  }
  const attempt = { number: job.attempts.length + 1, executionId: execution.id, workspaceId: job.workspaceId ?? execution.workspaceId,
    intentAt: Date.now(), unlaunched: true,
    sessionId: worker.sessionIdFor(execution.id, ticket.id, job.attempts.length + 1) }
  const notes = (comments || []).filter(comment => !/^EPIC (WORKER|DONE|BLOCKED)(\s|$)/.test(comment.body))
  if (notes.length) attempt.reviewComments = notes.slice(-5).map(({ id, body }) => ({
    id, body: body.length > 1000 ? body.slice(0, 1000) + ' [truncated]' : body,
  }))
  try { attempt.prompt = worker.promptFor(execution, ticket, { ...job, attempts: [...job.attempts, attempt] }, comments) }
  catch (error) {
    job.state = 'blocked'
    job.reason = error.message
    save(execution)
    return
  }
  job.state = 'launching'
  job.attempts.push(attempt)
  save(execution)
}

const reservations = all => all.flatMap(execution => included(execution).filter(ticket => active(execution.jobs[ticket.id]))
  .map(ticket => ({ execution, ticket, cwd: execution.jobs[ticket.id].cwd ?? execution.cwd })))

const conflicts = (execution, ticket, cwd, item) => {
  const pause = item.execution.plan.pauseAfter.includes(item.ticket.id) || execution.plan.pauseAfter.includes(ticket.id)
  if (pause && item.execution.id === execution.id) return true
  if (!sharedCwd(item.cwd, cwd)) return false
  return pause || item.cwd !== cwd || worker.conflicts(worker.ownership(cwd, ticket), worker.ownership(item.cwd, item.ticket))
}

const releaseUnlaunched = execution => {
  for (const job of Object.values(execution.jobs)) {
    const attempt = job.attempts.at(-1)
    if (job.state !== 'launching' || !attempt?.unlaunched || attempt.executionId !== execution.id) continue
    job.attempts.pop()
    job.state = 'paused'
    job.reason = 'Stopped before worker launch. No attempt used.'
    job.stoppedBeforeLaunch = true
  }
}

const pauseStale = (execution, error) => {
  execution.state = 'paused'
  execution.pause = { key: 'stale', reason: error.message }
  releaseUnlaunched(execution)
  save(execution)
}

const tick = async (execution, all) => {
  // Existing workers can settle while new launches are disabled.
  if (epicDisabled(execution.workspaceId)) return
  if (execution.state === 'staged') {
    const run = sessions.loadRun(execution.sourceSessionId, execution.sourceRunId, config.writeDir)
    if (!run?.endedAt) return
    let ready
    try { ready = JSON.parse(run.result) } catch {}
    if (run.status !== 'completed' || run.error || JSON.stringify(ready) !== JSON.stringify(execution.ready)) {
      execution.state = 'cancelled'
      execution.reason = 'Preparation did not complete with the saved READY identity.'
      save(execution)
      return
    }
    execution.state = 'running'
    save(execution)
  }
  if (execution.state !== 'running') return
  const after = execution.plan.pauseAfter.find(id => execution.jobs[id].state === 'completed' && !execution.acknowledgedPauses.includes(`after:${id}`))
  if (after) {
    execution.state = 'paused'
    execution.pause = { key: `after:${after}`, reason: `User pause after ${execution.plan.tickets.find(ticket => ticket.id === after).title}` }
    save(execution)
    return
  }
  const ready = eligible(execution)
  const pause = ready.find(ticket => execution.plan.pauseBefore.includes(ticket.id) && !execution.acknowledgedPauses.includes(`before:${ticket.id}`))
  if (pause) {
    execution.state = 'paused'
    execution.pause = { key: `before:${pause.id}`, reason: `User pause before ${pause.title}` }
    save(execution)
    return
  }
  let commentsByTicket
  if (ready.length || !Object.values(execution.jobs).some(active)) {
    try {
      commentsByTicket = await board().assertCurrent(execution, ready)
      for (const ticket of ready) checkPlacement(execution, ticket)
    }
    catch (error) {
      pauseStale(execution, error)
      return
    }
  }
  const waiting = new Set()
  for (const ticket of ready) {
    const job = execution.jobs[ticket.id]
    if (job.workspaceId && job.workspaceId !== execution.workspaceId && epicDisabled(job.workspaceId)) continue
    const cwd = job.cwd ?? execution.cwd
    const occupied = reservations(all).filter(item => item.execution.id !== execution.id || item.ticket.id !== ticket.id)
    // Three ticket jobs globally is the conservative default. Other agent runs
    // in this checkout have unknown ownership and fence all new ticket work.
    if (occupied.length >= 3 || occupied.filter(item => item.execution.id === execution.id).length >= execution.plan.maxConcurrency) break
    const foreign = sessionIndex.query({ statuses: busyStatuses, includeArchived: true })
      .find(item => {
        if (item.id === execution.sourceSessionId) return false
        const session = sessions.loadSession(item.id, config.writeDir)
        if (!session || !busyStatuses.includes(session.status)) return false
        const owner = workerSessionId(session)
        const otherCwd = canonicalCwd(session.cwd)
        if (!sharedCwd(otherCwd, cwd)) return false
        return !owner || !occupied.some(entry => entry.cwd === otherCwd &&
          entry.execution.jobs[entry.ticket.id].attempts.at(-1).sessionId === owner)
      })
    if (foreign) {
      waiting.add(foreign.id)
      continue
    }
    if (occupied.some(item => conflicts(execution, ticket, cwd, item))) continue
    try {
      // Earlier launches in this batch may have taken time. Check each card
      // both before reserving it and after publishing its worker intent.
      await board().assertLaunch(execution, ticket)
      if (job.state === 'pending') reserve(execution, ticket, commentsByTicket.get(ticket.id))
      await board().project(execution)
      if (job.state === 'launching') {
        await board().assertLaunch(execution, ticket)
        checkPlacement(execution, ticket)
      }
    } catch (error) {
      if (!error.stale) throw error
      pauseStale(execution, error)
      return
    }
    if (job.state === 'launching') {
      // Once launch can touch session storage its outcome must be reconciled,
      // even on a crash. Never refund an uncertain launch.
      delete job.attempts.at(-1).unlaunched
      save(execution)
      let launched = false
      try {
        worker.launch(execution, ticket, job, () => save(execution))
        launched = true
      }
      catch (error) {
        job.reason = error.message
        save(execution)
      }
      if (launched) await board().markLaunched(execution, ticket)
    }
    // A fast worker can finish during launch, after the ready list was built.
    const before = Object.values(execution.jobs).filter(active)
    reconcile(execution)
    if (before.some(job => !active(job))) pending = true
    if (execution.state !== 'running' || execution.plan.pauseAfter.includes(ticket.id)) break
  }
  if (waiting.size || waitingSessions(execution).length) {
    execution.waitingForSessionIds = [...waiting]
    execution.waitingForSessionId = execution.waitingForSessionIds[0]
    execution.reason = waiting.size ? waitingForCheckout : null
    save(execution)
    // A session can go idle before its ID is published.
    if (execution.waitingForSessionIds.some(id => !busyStatuses.includes(sessions.loadSession(id, config.writeDir)?.status))) pending = true
  }
  finishState(execution)
}

const recoverPreparations = async () => {
  for (const receipt of executions.preparations()) {
    if (receipt.state !== 'pending') continue
    if (epicDisabled(sessions.loadSession(receipt.sessionId, config.writeDir)?.workspaceId)) continue
    const run = sessions.loadRun(receipt.sessionId, receipt.runId, config.writeDir)
    if (!run?.endedAt) continue
    if (run.status !== 'completed' || run.error) {
      executions.finishPreparation(receipt)
      continue
    }
    let ready
    try {
      ready = JSON.parse(run.result)
      plans.validateReady(receipt.sessionId, ready)
    } catch {
      executions.finishPreparation(receipt)
      continue
    }
    try {
      // A crash after provider completion but before the plugin hook must not
      // lose the job. Only runs explicitly registered by the new launch path
      // participate: old coordinators and their tickets are never adopted.
      await prepare(receipt.sessionId, receipt.runId, ready)
      executions.finishPreparation(receipt)
    } catch (error) {
      if (error.code === 'EPIC_SCHEDULER_BUSY') throw error
      executions.finishPreparation(receipt, error.message)
      sessions.updateRun(receipt.sessionId, receipt.runId, { epicPreparationError: error.message }, config.writeDir)
    }
  }
}
const runPass = async () => {
  await recoverPreparations()
  await executions.withLock(async () => {
    const all = executions.list()
    // Free capacity before any execution tries to reserve it, regardless of
    // which execution happened to be first in the directory.
    for (const execution of all) {
      if (Object.values(execution.jobs).some(active)) reconcile(execution)
    }
    for (const execution of all) {
      try {
        if (['staged', 'running'].includes(execution.state)) await tick(execution, all)
        await board().project(execution)
        if (execution.boardError) {
          execution.boardError = null
          save(execution)
        }
      } catch (error) {
        execution.boardError = String(error.message || error).slice(0, 4000)
        save(execution)
      }
    }
  })
}

const pump = () => {
  pending = true
  if (pumping) return pumping
  clearTimeout(retry)
  pumping = Promise.resolve().then(async () => {
    try {
      while (pending) {
        pending = false
        await runPass()
        backoff = 100
      }
    } catch (error) {
      if (error.code !== 'EPIC_SCHEDULER_BUSY') throw error
      // Only retry a contended lease. A clean pass leaves no timer running.
      retry = setTimeout(() => pump().catch(report), backoff)
      retry.unref()
      backoff = Math.min(2000, backoff * 2)
    } finally {
      pumping = null
    }
  })
  return pumping
}

const report = error => process.stderr.write(`epic scheduling: ${error.message}\n`)

const needsRecovery = execution => {
  if (execution.boardError) return true
  if (execution.state === 'staged') return sessions.loadRun(execution.sourceSessionId, execution.sourceRunId, config.writeDir)?.endedAt
  const reserved = Object.values(execution.jobs).filter(active)
  if (reserved.some(job => {
    const id = job.attempts.at(-1)?.sessionId
    return !id || !worker.hasLiveOwner(id)
  })) return true
  if (execution.state === 'paused') return false
  if (execution.state !== 'running') return !execution.boardSettled && !reserved.length
  const waiting = waitingSessions(execution)
  if (waiting.length) {
    return waiting.some(id => !busyStatuses.includes(sessions.loadSession(id, config.writeDir)?.status))
  }
  return !reserved.length
}

const recover = async () => {
  if (pumping) return
  if (executions.preparations().some(item => item.state === 'pending' && sessions.loadRun(item.sessionId, item.runId, config.writeDir)?.endedAt) ||
      executions.list().some(needsRecovery)) await pump()
}

const wake = async ({ sessionId }) => {
  const session = sessions.loadSession(sessionId, config.writeDir)
  const owner = session && workerSessionId(session)
  if (pumping || executions.preparations().some(item => item.state === 'pending' && item.sessionId === sessionId) ||
      executions.list().some(execution => {
        if (execution.state === 'staged') return execution.sourceSessionId === sessionId
        if (execution.state === 'running' && waitingSessions(execution).includes(sessionId)) return true
        return Object.values(execution.jobs).some(job => active(job) && job.attempts.at(-1)?.sessionId === (owner || sessionId))
      })) await pump()
}

const listen = events => {
  const offIdle = events.onIdle(wake)
  const offFinish = events.onFinish(wake)
  return () => {
    offIdle()
    offFinish()
    clearTimeout(retry)
  }
}

const control = (id, action) => executions.withLock(async () => {
  const execution = executions.get(id)
  if (!execution) fail('Epic execution not found', 404)
  if (action === 'pause' && ['running', 'paused'].includes(execution.state)) {
    execution.state = 'paused'
    execution.pause ||= { key: 'manual', reason: 'Paused by the user. Running tickets may finish.' }
  } else if (action === 'resume' && execution.state === 'paused') {
    if (execution.pause?.key === 'stale') fail('Preparation changed. Resolve the board context and stop this execution before preparing again.')
    await board().assertCurrent(execution)
    if (execution.pause?.key) execution.acknowledgedPauses.push(execution.pause.key)
    execution.pause = null
    execution.state = 'running'
  } else if (action === 'stop' && !['completed', 'scope_completed', 'cancelled'].includes(execution.state)) {
    execution.state = 'cancelled'
    execution.boardSettled = false
    execution.reason = 'Stopped by the user. Running sessions are being cancelled.'
    releaseUnlaunched(execution)
    save(execution)
    for (const job of Object.values(execution.jobs).filter(active)) {
      const attempt = job.attempts.at(-1)
      if (attempt.sessionId && sessions.loadSession(attempt.sessionId, config.writeDir)) require('./Harness').stop(attempt.sessionId)
      else {
        job.state = 'paused'
        job.reason = 'Cancelled before launch'
      }
    }
  } else fail('Action is not valid for this execution state')
  save(execution)
  return execution
})

const view = execution => execution && { ...execution,
  jobs: Object.fromEntries(Object.entries(execution.jobs).map(([id, job]) => [id, { ...job,
    attempts: job.attempts.map(({ prompt, ...attempt }) => ({ ...attempt,
      intentSessionId: attempt.sessionId || null,
      sessionId: attempt.sessionCreatedAt ? attempt.sessionId : null,
      transcriptLink: attempt.sessionCreatedAt ? `/?workspace=${attempt.workspaceId ?? job.workspaceId ?? execution.workspaceId}&session=${attempt.sessionId}` : null })) }])) }

module.exports = { prepare, pump, wake, recover, listen, control, get: id => view(executions.get(id)),
  list: workspaceId => executions.list(workspaceId).map(view) }
