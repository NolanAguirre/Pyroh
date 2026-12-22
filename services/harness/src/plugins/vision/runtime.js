const crypto = require('crypto')
const fs = require('fs')
const { retryMembers } = require('../council/recovery')
const { resumePoint, seatRecovery } = require('./recovery')

const HARNESS_VISION_IMPLEMENT_TIMEOUT_MS = process.env.HARNESS_VISION_IMPLEMENT_TIMEOUT_MS

const SUMMARY_TIMEOUT_MS = 900000
const STATUS_TIMEOUT_MS = 1800000
const STATUS_LOCK_TIMEOUT_MS = 10000
const IMPLEMENT_TIMEOUT_MS = Number(HARNESS_VISION_IMPLEMENT_TIMEOUT_MS) > 0 ? Number(HARNESS_VISION_IMPLEMENT_TIMEOUT_MS) : 21600000
const MAX_BRIEF = 20000
const MAX_RESULT = 50000
const MAX_ANSWER = 20000
const MAX_RECOVERIES = 10
const DEFAULT_MODE = 'vision'

const errorText = (error) => error?.message || String(error)
const clip = (value) => typeof value === 'string' ? value.slice(0, MAX_RESULT) : null
// A halt ends or pauses the run with a visible stopping reason.
const halt = (status, code, message) => Object.assign(new Error(message), { halt: { status, code } })
const shutdown = () => Object.assign(new Error('API server is shutting down'), { shutdown: true })
const turnError = (message) => new Error(message)
const memberName = member => member.name || member.id
const userQuestions = (result, ballots) => {
  // Older councils carried their explicit requests on ratification ballots.
  const requests = result.escalations ?? ballots.filter(ballot => ballot.valid && ballot.humanRequired)
  return requests.map(({ memberId, reason, questions }) => ({
    memberId, reason,
    questions: Array.isArray(questions) ? questions.filter(text => typeof text === 'string' && text.trim()) : [],
  })).filter(request => request.questions.length)
}

// Vision owns coordination and document gates. Sessions, councils and storage
// use the existing host infrastructure. All coordinator state belongs to this factory.
const createVisionRuntime = (host, definition) => {
  // Load host infrastructure only after the registry has created this runtime.
  const config = require('../../config')
  const Harness = require('../../harness/Harness')
  const sessions = require('../../store/sessionStore')
  const sessionLock = require('../../store/sessionLock')
  const queuedMessages = require('../../store/queuedMessageStore')
  const delegation = require('../../harness/delegation')
  const { identity, ownerAlive } = sessionLock
  const registry = require('../../registry')
  const { invokeInWorkspace } = require('../../harness/pluginRuntime')
  const canonical = require('../../registry/requestKey')
  const council = (workspaceId, operation, input) => invokeInWorkspace(workspaceId, 'council', operation, input)
  const documents = require('../../store/visionStore')
  const visionAccess = require('../../harness/visionAccess')
  const { resolveSessionDefaults } = require('../../store/sessionDefaults')
  const { waitForChange } = require('../../harness/lifecycleWait')
  const { awaitTurn, awaitSettled } = require('../../harness/sessionTurn')
  const { turnChain, started: turnStarted } = require('../../store/groups/turns')
  const store = require('./store')(host.writeDir)
  const settings = require('./settings')(config.dbPath)
  const { savedMode } = require('./savedMode')
  const owner = { pid: process.pid, identity: identity(), token: crypto.randomUUID() }
  const active = new Map()
  const waitOptions = run => ({
    signal: active.get(run.id).signal, stopFile: store.stopFile(run.id), check: () => check(run),
  })
  let closing = false

  const save = (run) => {
    run.updatedAt = Date.now()
    store.write(run)
  }
  const revisions = (workspaceId) => Object.fromEntries(documents.discover(workspaceId).documents
    .map(item => [item.document, item.exists ? item.revision : null]))
  const check = (run) => {
    if (closing) throw shutdown()
    if (run.status !== 'running') throw halt(run.status, run.stopReason?.code || 'stopped', run.stopReason?.message || 'Vision mode stopped')
    if (store.stopRequested(run.id)) throw halt('stopped', 'stopped', 'Stopped by the user')
  }
  const ownsLatest = (sessionId, runId, result) => {
    if (!sessionId || !runId) return false
    const runs = sessions.listRuns(sessionId, host.writeDir)
    const latest = runs.at(-1)
    if (!latest || (result && result.id !== latest.id)) return false
    return turnChain(runs, runId).some(turn => turn.id === latest.id)
  }
  const requireLatest = (sessionId, runId, result) => {
    if (!ownsLatest(sessionId, runId, result) || (result && !turnStarted(result))) {
      throw new Error('Session no longer belongs to this Vision turn')
    }
  }
  const stopSession = (sessionId, runId) => {
    if (!sessionId || !runId) return
    try {
      const session = sessions.loadSession(sessionId, host.writeDir)
      if (!session || !['running', 'awaiting_input', 'subagent', 'queued'].includes(session.status)) return
      if (!ownsLatest(sessionId, runId)) return
      Harness.stop(sessionId)
    } catch (error) { process.stderr.write(`Vision mode stop ${sessionId}: ${errorText(error)}\n`) }
  }
  const finish = (run, status, code, message) => {
    if (run.status !== 'running') return
    const cycle = run.cycles.at(-1)
    if (cycle && !cycle.endedAt) {
      cycle.outcome = code
      cycle.endedAt = Date.now()
    }
    run.status = status
    delete run.pendingRetry
    run.stopReason = { code, message }
    if (status === 'awaiting_user') run.pausedAt = Date.now()
    else run.endedAt = Date.now()
    save(run)
  }

  const requireWorkspace = (workspaceId) => {
    const workspace = host.workspaces.inspect(workspaceId)
    if (!workspace || workspace.deleted) throw store.fail('Workspace not found', 404)
    try { if (!fs.statSync(workspace.cwd).isDirectory()) throw new Error('not a directory') }
    catch { throw store.fail('Workspace directory is unavailable') }
    return workspace
  }
  // Only an explicit seat retry pins a roster for the rest of this run.
  const resolveMembers = (workspace, members) => council(workspace.id, 'members', members ? { members } : undefined)
  const authorize = (run) => {
    if ((run.mode || DEFAULT_MODE) !== host.mode) throw store.fail('Vision mode run belongs to another mode', 409)
    return host.assertMode(run.workspaceId, savedMode(run), run.implementer?.provider)
  }
  const definitionFor = (run) => {
    try {
      requireWorkspace(run.workspaceId)
      authorize(run)
      return definition
    } catch (error) { throw halt('failed', 'configuration', errorText(error)) }
  }
  const hook = (name, call) => {
    try { return call() }
    catch (error) { throw halt('failed', 'configuration', `The mode's ${name} hook failed: ${errorText(error)}`) }
  }
  const promptFrom = (name, call) => {
    const value = hook(name, call)
    if (typeof value !== 'string' || !value.trim()) throw halt('failed', 'configuration', `The mode's ${name} hook returned no prompt`)
    return value
  }
  const contextFor = (run, cycle) => ({
    workspace: requireWorkspace(run.workspaceId), cycle: cycle.number, cycleCount: run.cycleCount,
    completeVision: run.completeVision === true,
    userInput: run.userInput.map(({ cycle: number, answer, questions }) => ({ cycle: number, answer, questions })),
    earlier: run.cycles.filter(item => item.outcome === 'implemented').slice(-settings.limits.cycleCount.maximum)
      .map(item => ({ cycle: item.number, step: item.council.title || '' })),
  })
  const assertIdle = (workspaceId, exceptId, failedAt) => {
    const others = store.forWorkspace(workspaceId).list().filter(run => run.id !== exceptId)
    const busy = others.find(store.isActive)
    if (busy) throw store.fail(`Vision mode run ${busy.id} is already active in this workspace`, 409)
    if (failedAt && others.some(run => run.updatedAt > failedAt)) {
      throw store.fail('Another Vision run has progressed since this failure.', 409)
    }
  }

  const beginCycle = (run, previous) => {
    let members
    let start
    try {
      members = resolveMembers(requireWorkspace(run.workspaceId), run.retryMembers)
      start = revisions(run.workspaceId)
    } catch (error) { throw halt('failed', 'configuration', errorText(error)) }
    if (!start.vision) throw halt('failed', 'configuration', 'The vision document no longer exists')
    const attempt = run.cycles.filter(cycle => cycle.number === run.cycle).length + 1
    const cycle = {
      key: `${run.cycle}.${attempt}`, number: run.cycle, attempt, startedAt: Date.now(), endedAt: null,
      members, revisions: { start }, summaries: [], council: null, implementation: null, statusRefresh: null, outcome: null,
    }
    if (previous && previous.number === cycle.number && canonical(previous.revisions.start) === canonical(start)) {
      cycle.summaries = previous.summaries.filter(summary => summary.status === 'completed' &&
        members.some(member => member.id === summary.memberId && member.provider === summary.provider && member.model === summary.model))
    }
    delete run.pendingRetry
    run.cycles.push(cycle)
    save(run)
    return cycle
  }
  const councilOrigin = (run, cycle) => ({
    id: cycle.council.runId, visionId: run.id, cycleNumber: cycle.number,
  })
  const ownedCouncil = (run, cycle) => {
    const current = council(run.workspaceId, 'get', { id: cycle.council.runId })
    if (current && (!current.vision || current.workspaceId !== run.workspaceId ||
        current.cycleKey !== `${run.id}:${cycle.number}`)) {
      throw halt('failed', 'council_failed', 'Council does not belong to this Vision cycle')
    }
    return current
  }

  const verifyBrief = (run, cycle, brief) => {
    if (/^\s*VISION UNAVAILABLE/i.test(brief)) throw new Error(`could not read the documents: ${brief.trim().slice(0, 500)}`)
    const known = [cycle.revisions.start.vision, revisions(run.workspaceId).vision].filter(Boolean)
    if (!known.some(revision => brief.includes(revision))) {
      throw new Error('the brief does not cite the current vision revision, so a complete Vision MCP read cannot be confirmed')
    }
  }
  const summarizeFor = async (run, cycle, definition, member, summary) => {
    const label = `${memberName(member)} summarizer`
    try {
      check(run)
      const api = host.api(run.workspaceId)
      const recover = Boolean(summary.runId)
      if (recover && !summary.sessionId) throw new Error(`${label}: missing original session`)
      if (!summary.sessionId) {
        summary.sessionId = api.sessions.create({ ...member, mode: 'ask' }).id
        summary.status = 'running'
        summary.startedAt = Date.now()
        save(run)
      } else {
        const session = api.sessions.inspect(summary.sessionId)
        if (session.workspaceId !== run.workspaceId || session.provider !== member.provider || session.model !== member.model) {
          throw new Error(`${label}: session has changed`)
        }
      }
      const { sessionId } = summary
      if (!summary.runId) {
        if (sessions.listRuns(sessionId, host.writeDir).length) throw new Error(`${label}: cannot identify the original turn`)
        summary.status = 'running'
        summary.startedAt = Date.now()
        api.storage.updateSession(sessionId, {
          name: `Vision ${run.id.slice(0, 8)} cycle ${cycle.number} / ${label}`, mode: 'ask',
        })
        Harness.spawnRun(sessionId, 'run', {
          mode: 'ask', delegationEligible: false,
          prompt: promptFrom('summarize', () => definition.summarize({
            ...contextFor(run, cycle), member: { id: member.id, provider: member.provider, model: member.model },
          })),
          onPrepared: (record) => {
            summary.runId = record.id
            save(run)
          },
        })
      }
      const brief = await awaitTurn({
        sessionId, runId: summary.runId, label, startedAt: summary.startedAt, recover,
        followDelegation: recover && sessions.loadRun(sessionId, summary.runId, host.writeDir)?.delegationEligible !== false,
        deadline: summary.startedAt + SUMMARY_TIMEOUT_MS, ...waitOptions(run), fail: turnError, maxAnswer: MAX_BRIEF,
      })
      requireLatest(sessionId, summary.runId)
      if (brief === null) {
        summary.sessionId = null
        summary.runId = null
        return summarizeFor(run, cycle, definition, member, summary)
      }
      try { verifyBrief(run, cycle, brief) }
      catch (error) { throw new Error(`${label}: ${errorText(error)}`) }
      summary.brief = brief
      summary.status = 'completed'
      summary.endedAt = Date.now()
      save(run)
    } catch (error) {
      if (error.shutdown) throw error
      stopSession(summary.sessionId, summary.runId)
      summary.status = 'failed'
      summary.error = errorText(error)
      summary.endedAt = Date.now()
      save(run)
      throw error
    }
  }
  const summarize = async (run, cycle, definition) => {
    check(run)
    run.phase = 'summarizing'
    cycle.summaries = cycle.members.map(member => {
      const saved = cycle.summaries.find(summary => summary.memberId === member.id &&
        summary.provider === member.provider && summary.model === member.model)
      if (saved?.status === 'completed') {
        if (typeof saved.brief === 'string' && saved.brief.length <= MAX_BRIEF &&
            saved.brief.includes(cycle.revisions.start.vision) && !/^\s*VISION UNAVAILABLE/i.test(saved.brief)) return saved
      } else if (saved && ['pending', 'running', 'failed'].includes(saved.status)) return saved
      return {
        memberId: member.id, provider: member.provider, model: member.model,
        sessionId: null, runId: null, status: 'pending', brief: null, error: null,
      }
    })
    save(run)
    const results = await Promise.allSettled(cycle.members.map(async (member, index) => {
      const summary = cycle.summaries[index]
      if (summary.status === 'completed') return
      if (summary.status === 'failed') throw turnError(summary.error || `${memberName(member)} summarizer failed`)
      await summarizeFor(run, cycle, definition, member, summary)
    }))
    const failures = results.filter(result => result.status === 'rejected').map(result => result.reason)
    if (!failures.length) return
    const control = failures.find(error => error.shutdown) || failures.find(error => error.halt)
    if (control) throw control
    throw halt('failed', 'summary_failed', failures.map(errorText).join('\n'))
  }

  const deliberate = async (run, cycle, definition) => {
    check(run)
    run.phase = 'council'
    const decision = cycle.council ??= {
      runId: crypto.randomUUID(), status: 'running', phase: null, reason: null, handoff: null, title: null, rounds: 0, proposal: null, ballots: [],
    }
    save(run)
    let result
    try {
      const origin = councilOrigin(run, cycle)
      let deliberation = ownedCouncil(run, cycle)
      if (run.pendingRetry) {
        deliberation = council(run.workspaceId, 'retryVision', { ...origin, body: run.pendingRetry })
        delete run.pendingRetry
      } else if (!deliberation) {
        if (decision.startedAt || decision.status !== 'running' || decision.rounds) throw new Error('Council run disappeared')
        const request = hook('deliberate', () => definition.deliberate(contextFor(run, cycle)))
        if (!request || typeof request.prompt !== 'string' || !request.prompt.trim()) throw halt('failed', 'configuration', "The mode's deliberate hook returned no prompt")
        deliberation = council(run.workspaceId, 'startVision', {
          ...origin, sourceSessionId: run.sourceSessionId, completeVision: run.completeVision === true,
          members: cycle.members, prompt: request.prompt,
          ...(typeof request.guidance === 'string' && request.guidance.trim() ? { guidance: request.guidance } : {}),
          briefs: Object.fromEntries(cycle.summaries.map(summary => [summary.memberId, summary.brief])),
        })
      }
      decision.startedAt = deliberation.createdAt
      decision.phase = deliberation.phase ?? null
      save(run)
      result = await waitForChange({
        signal: active.get(run.id).signal,
        files: [council(run.workspaceId, 'runFile', { id: decision.runId }), store.stopFile(run.id)],
      }, () => {
        check(run)
        const current = council(run.workspaceId, 'resumeVision', origin)
        if (!current) throw new Error('Council run disappeared')
        if (decision.rounds !== current.rounds.length || decision.phase !== (current.phase ?? null)) {
          decision.rounds = current.rounds.length
          decision.phase = current.phase ?? null
          save(run)
        }
        if (current.status !== 'running') return current
      })
      check(run)
    } catch (error) {
      if (error.shutdown) throw error
      try { if (ownedCouncil(run, cycle)) council(run.workspaceId, 'stop', { id: decision.runId }) }
      catch (stopError) { if (stopError.status !== 404) process.stderr.write(`Vision mode council stop ${decision.runId}: ${errorText(stopError)}\n`) }
      decision.status = error.halt?.status === 'stopped' ? 'stopped' : 'failed'
      decision.reason = errorText(error)
      save(run)
      if (error.halt) throw error
      throw halt('failed', 'council_failed', errorText(error))
    }
    const last = result.rounds.at(-1)
    decision.status = result.status
    decision.phase = result.phase ?? null
    decision.reason = result.reason
    decision.rounds = result.rounds.length
    decision.proposal = last?.proposal?.text ?? null
    decision.ballots = (last?.ballots || []).map(({ memberId, valid, approve, humanRequired, reason, questions }) => ({
      memberId, valid, approve, humanRequired, reason, questions: questions || [],
    }))
    if (result.status === 'agreed') {
      if (typeof result.message !== 'string' || result.message !== decision.proposal ||
          hook('actionable', () => definition.actionable(result.message)) !== true) {
        save(run)
        throw halt('failed', 'not_actionable', 'The council did not return the exact ratified proposal as an actionable implementation handoff.')
      }
      const title = definition.title ? hook('title', () => definition.title(result.message)) : null
      decision.title = String(title || result.message.trim().split('\n')[0]).slice(0, 200)
      decision.handoff = result.message
      save(run)
      return
    }
    save(run)
    if (result.status === 'stopped' || (result.status === 'human_required' && result.reason === 'Council stopped by the user')) {
      throw halt('stopped', 'stopped', result.reason || 'The council was stopped')
    }
    if (result.status === 'cannot_agree') {
      throw halt('stopped', 'cannot_agree', result.reason || 'The council could not agree on an implementation handoff.')
    }
    if (result.status === 'human_required') {
      const requests = result.escalations || []
      if (run.completeVision && requests.length === cycle.members.length && cycle.members.every(member =>
        requests.some(request => request.memberId === member.id && request.visionComplete === true))) {
        cycle.revisions.end = revisions(run.workspaceId)
        if (canonical(cycle.revisions.start) !== canonical(cycle.revisions.end)) {
          cycle.outcome = 'documents_changed'
          cycle.endedAt = Date.now()
          save(run)
          return
        }
        run.questions = userQuestions(result, decision.ballots)
        throw halt('completed', 'vision_complete', 'The council unanimously agreed that the vision is complete. What should the vision cover next?')
      }
      run.questions = userQuestions(result, decision.ballots)
      if (run.questions.length) {
        const names = run.questions.map(({ memberId }) => memberName(cycle.members.find(member => member.id === memberId) || { id: memberId }))
        throw halt('awaiting_user', 'user_input', `${names.join(', ')} asked for user input before a next step is chosen`)
      }
    }
    throw halt('failed', 'council_failed', result.reason || 'The council stopped without a decision')
  }

  const assertImplementer = (run, sessionId) => {
    authorize(run)
    const session = host.api(run.workspaceId).sessions.inspect(sessionId)
    host.assertMode(run.workspaceId, savedMode(run), session.provider)
    registry.requireMode(requireWorkspace(run.workspaceId), 'agent', { provider: session.provider })
    if (!visionAccess.writableFor({ ...session, mode: 'agent' })) {
      throw new Error('The implementer no longer has writable Vision MCP access. Check its sandbox and permission settings.')
    }
    return session
  }

  const implement = async (run, cycle, definition) => {
    check(run)
    // Agreement gate: nothing is implemented without a unanimously approved handoff.
    const decision = cycle.council
    if (decision?.status !== 'agreed' || !decision.handoff ||
        (decision.proposal != null && decision.proposal !== decision.handoff) ||
        hook('actionable', () => definition.actionable(decision.handoff)) !== true) {
      throw halt('failed', 'council_failed', 'No agreed handoff exists for this cycle')
    }
    if (cycle.implementation?.status === 'completed') return
    if (['failed', 'stopped'].includes(cycle.implementation?.status)) {
      throw halt('failed', 'implementation_failed', cycle.implementation.error || 'Implementation needs intervention')
    }
    run.phase = 'implementing'
    let implementation = cycle.implementation
    try {
      const workspace = requireWorkspace(run.workspaceId)
      authorize(run)
      registry.requireMode(workspace, 'agent', { provider: run.implementer.provider })
      if (!implementation) {
        // Provider options follow the saved Harness session defaults for that provider.
        const target = resolveSessionDefaults({ defaultsContext: 'harness', ...run.implementer }, host.writeDir)
        if (!visionAccess.writableFor({ ...target, workspaceId: run.workspaceId, mode: 'agent' })) {
          throw new Error('The implementer would not get writable Vision MCP access. Check HARNESS_MCP_URL and the provider sandbox or permission defaults.')
        }
        const api = host.api(run.workspaceId)
        const session = api.sessions.create({ ...target, mode: 'agent' })
        implementation = {
          sessionId: session.id, provider: target.provider, model: target.model, runId: null,
          status: 'running', result: null, error: null, startedAt: Date.now(), endedAt: null,
        }
        cycle.implementation = implementation
        save(run)
      }
      assertImplementer(run, implementation.sessionId)
      if (!implementation.runId) {
        // onPrepared persists the exact ID before dispatch. An unidentified
        // turn in the session is not evidence that Vision launched it.
        if (sessions.listRuns(implementation.sessionId, host.writeDir).length) {
          throw new Error('Cannot identify the implementation turn after interruption')
        }
        host.api(run.workspaceId).storage.updateSession(implementation.sessionId, {
          name: `Vision ${run.id.slice(0, 8)} cycle ${cycle.number} / implementer`, mode: 'agent',
        })
        cycle.revisions.beforeImplementation = revisions(run.workspaceId)
        save(run)
        Harness.spawnRun(implementation.sessionId, 'run', {
          mode: 'agent',
          prompt: promptFrom('implement', () => definition.implement({ ...contextFor(run, cycle), handoff: cycle.council.handoff })),
          onPrepared: (record) => {
            implementation.runId = record.id
            save(run)
          },
        })
      }
      requireLatest(implementation.sessionId, implementation.runId)
      const latest = await awaitSettled({
        sessionId: implementation.sessionId, label: 'implementer', deadline: implementation.startedAt + IMPLEMENT_TIMEOUT_MS,
        ...waitOptions(run), fail: turnError,
        onProgress: (status) => {
          if (implementation.status === status) return
          implementation.status = status
          save(run)
        },
      })
      requireLatest(implementation.sessionId, implementation.runId, latest)
      implementation.status = 'completed'
      implementation.result = clip(latest.result)
      implementation.endedAt = Date.now()
      save(run)
    } catch (error) {
      if (error.shutdown) throw error
      if (implementation) {
        stopSession(implementation.sessionId, implementation.runId)
        implementation.status = error.halt?.status === 'stopped' ? 'stopped' : 'failed'
        implementation.error = errorText(error)
        implementation.endedAt = Date.now()
        save(run)
      }
      if (error.halt) throw error
      throw halt('failed', 'implementation_failed', `Implementation needs intervention: ${errorText(error)}`)
    }
  }

  // The recorded result belongs to the last automatic delivery, which may
  // differ from the original implementation turn. Never adopt a later message.
  const assertRefreshResume = (run, cycle, session) => {
    const implementation = cycle.implementation
    const { sessionId, runId } = implementation
    if (session.id !== sessionId || session.workspaceId !== run.workspaceId || session.mode !== 'agent' ||
        session.provider !== implementation.provider || session.model !== implementation.model ||
        session.parentSessionId || session.archived || session.stopRequestedAt || !session.providerAgentId) {
      throw store.fail('The original Vision implementer session is no longer available.', 409)
    }
    if (!['idle', 'completed', 'finished'].includes(session.status) || queuedMessages.hasWork(sessionId, host.writeDir) ||
        delegation.hasPendingChildren(sessionId, { includeSilent: true })) {
      throw store.fail('The Vision implementer still has active or queued work.', 409)
    }
    const turns = sessions.listRuns(sessionId, host.writeDir)
    const latest = turns.at(-1)
    if (turns[0]?.id !== runId || turnChain(turns, runId).length !== turns.length ||
        turns.some(turn => turn.sessionId !== sessionId || turn.mode !== 'agent' || turn.status !== 'completed' ||
          !turn.endedAt || turn.endedAt > implementation.endedAt || (turn.workspaceId && turn.workspaceId !== run.workspaceId)) ||
        (latest.providerAgentId && latest.providerAgentId !== session.providerAgentId) ||
        clip(latest.result) !== implementation.result) {
      throw store.fail('The session history no longer matches the completed Vision implementation.', 409)
    }
    const decision = council(run.workspaceId, 'get', { id: cycle.council.runId })
    if (!decision?.vision || decision.workspaceId !== run.workspaceId || decision.cycleKey !== `${run.id}:${cycle.number}` ||
        decision.status !== 'agreed' || decision.message !== cycle.council.handoff) {
      throw store.fail('The original Council agreement could not be confirmed.', 409)
    }
    if (canonical(cycle.revisions.beforeImplementation) !== canonical(revisions(run.workspaceId))) {
      throw store.fail('The Vision documents have changed since implementation began.', 409)
    }
  }

  const startRefresh = (run, cycle, definition, deadline) => {
    const { sessionId, runId } = cycle.implementation
    const { signal, stopFile, check } = waitOptions(run)
    const lockDeadline = Math.min(deadline, Date.now() + STATUS_LOCK_TIMEOUT_MS)
    return waitForChange({ signal, files: [stopFile] }, retry => {
      check()
      if (Date.now() >= lockDeadline) throw turnError('status refresh: timed out waiting for the session lock')

      // spawnRun reuses our lease. Keep it from the ownership check through
      // dispatch, and retry only acquisition, never a launch attempt.
      let lock
      try {
        if (!sessionLock.holds(sessionId, host.writeDir)) lock = sessionLock.acquire(sessionId, host.writeDir)
      } catch (error) {
        if (error.status !== 409) throw error
      }
      if (!lock) {
        requireLatest(sessionId, runId)
        retry(Math.min(lockDeadline, Date.now() + 100))
        return
      }
      const dispatch = () => {
        const session = assertImplementer(run, sessionId)
        if (cycle.statusRefresh.resumed) assertRefreshResume(run, cycle, session)
        else requireLatest(sessionId, runId)
        Harness.spawnRun(sessionId, 'run', {
          mode: 'agent', delegationEligible: false, prompt: promptFrom('refresh', () => definition.refresh({ ...contextFor(run, cycle), handoff: cycle.council.handoff })),
          onPrepared: (record) => {
            cycle.statusRefresh.runId = record.id
            save(run)
          },
        })
        return true
      }
      try {
        return cycle.statusRefresh.resumed
          ? delegation.withDeliveryLock(sessionId, dispatch, { nonblock: true })
          : dispatch()
      } finally { lock.release() }
    })
  }

  // The implementer's report is recorded as a report only. The cycle counts as
  // complete once the current-status document really changed, so the next
  // cycle's summarizers read status written after this implementation.
  const newRefresh = () => ({
    runId: null, status: 'running', updated: false, visionChanged: false, result: null, error: null, startedAt: Date.now(), endedAt: null,
  })
  const refreshStatus = async (run, cycle, definition) => {
    check(run)
    if (cycle.statusRefresh?.status === 'completed') {
      const recorded = cycle.revisions.end?.['current-status']
      if (cycle.statusRefresh.updated ?? (recorded && recorded !== cycle.revisions.beforeImplementation?.['current-status'])) return
    }
    if (cycle.statusRefresh && cycle.statusRefresh.status !== 'running') {
      throw halt('failed', 'status_not_refreshed', cycle.statusRefresh.error || 'Could not confirm the current-status update')
    }
    run.phase = 'status'
    const { sessionId } = cycle.implementation
    const refresh = cycle.statusRefresh ??= newRefresh()
    save(run)
    try {
      const deadline = refresh.startedAt + STATUS_TIMEOUT_MS
      if (refresh.runId) {
        assertImplementer(run, sessionId)
        requireLatest(sessionId, refresh.runId)
      } else await startRefresh(run, cycle, definition, deadline)
      const latest = await awaitSettled({
        sessionId, label: 'status refresh', deadline,
        ...waitOptions(run), fail: turnError,
      })
      requireLatest(sessionId, refresh.runId, latest)
      const before = cycle.revisions.beforeImplementation
      const end = revisions(run.workspaceId)
      cycle.revisions.end = end
      refresh.result = clip(latest.result)
      refresh.updated = Boolean(end['current-status'] && end['current-status'] !== before['current-status'])
      // Only the user may change the vision. A change is surfaced, not undone.
      refresh.visionChanged = end.vision !== cycle.revisions.start.vision
      if (!refresh.updated) throw new Error('The current-status document was not changed after the implementation, so the next cycle would decide from stale status')
      refresh.status = 'completed'
      refresh.endedAt = Date.now()
      save(run)
    } catch (error) {
      if (error.shutdown) throw error
      stopSession(sessionId, refresh.runId)
      refresh.status = error.halt?.status === 'stopped' ? 'stopped' : 'failed'
      refresh.error = errorText(error)
      refresh.endedAt = Date.now()
      save(run)
      if (error.halt) throw error
      throw halt('failed', 'status_not_refreshed', errorText(error))
    }
  }

  const cancelWork = (run) => {
    const cycle = run.cycles.at(-1)
    if (!cycle || cycle.endedAt) return
    for (const summary of cycle.summaries) {
      if (['running', 'pending'].includes(summary.status)) stopSession(summary.sessionId, summary.runId)
    }
    if (cycle.council?.status === 'running') {
      try { if (ownedCouncil(run, cycle)) council(run.workspaceId, 'stop', { id: cycle.council.runId }) }
      catch (error) { host.log(`Council stop ${cycle.council.runId}: ${errorText(error)}`) }
    }
    if (cycle.implementation && (cycle.implementation.status !== 'completed' || cycle.statusRefresh?.status === 'running')) {
      stopSession(cycle.implementation.sessionId, cycle.statusRefresh ? cycle.statusRefresh.runId : cycle.implementation.runId)
    }
  }

  const sourcesChanged = (run, cycle) => canonical(cycle.revisions.start) !== canonical(revisions(run.workspaceId))
  const discardStale = (run, cycle) => {
    if (cycle.council?.status === 'running') {
      const current = ownedCouncil(run, cycle)
      if (current?.status === 'running') council(run.workspaceId, 'stop', { id: current.id })
      if (current?.status === 'stopped') throw halt('stopped', 'stopped', current.reason || 'The council was stopped')
      cycle.council.status = current?.status === 'running' ? 'stopped' : current?.status || 'failed'
    }
    for (const summary of cycle.summaries) {
      if (!['running', 'pending'].includes(summary.status)) continue
      stopSession(summary.sessionId, summary.runId)
      summary.status = 'failed'
      summary.error = 'Vision documents changed during summarization'
      summary.endedAt = Date.now()
    }
    cycle.outcome = 'documents_changed'
    cycle.endedAt = Date.now()
    delete run.pendingRetry
    save(run)
  }

  const execute = async run => {
    try {
      while (true) {
        check(run)
        const definition = definitionFor(run)
        let cycle = run.cycles.at(-1)
        if (cycle && !cycle.endedAt && cycle.number !== run.cycle) throw new Error('Unexpected open Vision cycle')
        if (!cycle || cycle.endedAt) {
          if (run.pendingRetry && cycle?.number === run.cycle && cycle.outcome === 'council_failed' && !sourcesChanged(run, cycle)) {
            cycle.members = run.retryMembers
            cycle.outcome = null
            cycle.endedAt = null
            cycle.council.status = 'running'
          } else {
            cycle = beginCycle(run, run.pendingRetry || cycle?.outcome === 'interrupted' ? cycle : null)
          }
        }
        // Once a writable turn is reserved, only that session can finish
        // the cycle. A status edit itself changes the document revisions.
        if (!cycle.implementation && !cycle.statusRefresh) {
          if (sourcesChanged(run, cycle)) {
            discardStale(run, cycle)
            continue
          }
          if (!cycle.council) {
            await summarize(run, cycle, definition)
            if (sourcesChanged(run, cycle)) {
              discardStale(run, cycle)
              continue
            }
          }
          if (!cycle.council?.handoff) await deliberate(run, cycle, definition)
          if (cycle.outcome === 'documents_changed') continue
          if (sourcesChanged(run, cycle)) {
            discardStale(run, cycle)
            continue
          }
        }
        if (cycle.statusRefresh && cycle.implementation?.status !== 'completed') {
          throw halt('failed', 'implementation_failed', 'Status refresh has no completed implementation')
        }
        if (cycle.implementation?.status !== 'completed') await implement(run, cycle, definition)
        await refreshStatus(run, cycle, definition)
        cycle.outcome = 'implemented'
        cycle.endedAt = Date.now()
        if (!run.completeVision && run.cycle >= run.cycleCount) {
          finish(run, 'completed', 'cycle_limit', `Completed ${run.cycleCount} of ${run.cycleCount} cycles`)
          return
        }
        // Closing this cycle and opening the next number is one write.
        run.cycle += 1
        run.phase = null
        save(run)
      }
    } catch (error) {
      // On shutdown the run stays as it is for the next coordinator to adopt.
      if (error.shutdown) return
      cancelWork(run)
      if (error.halt) finish(run, error.halt.status, error.halt.code, errorText(error))
      else finish(run, 'failed', 'interrupted', errorText(error))
    } finally { active.delete(run.id) }
  }
  const pending = new Set()
  const launch = run => {
    active.set(run.id, new AbortController())
    const task = new Promise(resolve => setImmediate(resolve)).then(() => execute(run))
      .catch(error => {
        host.log(`Run ${run.id}: ${errorText(error)}`)
        active.delete(run.id)
      }).finally(() => pending.delete(task))
    pending.add(task)
  }

  const abandoned = (run) => run.status === 'running' && (!ownerAlive(run.owner) ||
    (run.owner?.pid === owner.pid && (run.owner.token !== owner.token || !active.has(run.id))))
  // Claim the open attempt before joining any existing sessions or council.
  const adopt = (id, workspaceId) => store.withLock(id, () => {
    const run = store.forWorkspace(workspaceId).read(id)
    if (!run || (run.mode || DEFAULT_MODE) !== host.mode || !abandoned(run)) return
    if (store.stopRequested(id)) {
      cancelWork(run)
      finish(run, 'stopped', 'stopped', 'Stopped by the user')
      return
    }
    // Let the watcher retry conflicts. If several runs were interrupted,
    // choose one consistently so they never wait on each other.
    const blocked = store.forWorkspace(workspaceId).list().some(other => {
      if (other.id === id || !store.isActive(other)) return false
      if (other.status === 'awaiting_user') return true
      const sameMode = (other.mode || DEFAULT_MODE) === host.mode
      if (sameMode ? !abandoned(other) : ownerAlive(other.owner)) return true
      return other.createdAt < run.createdAt || (other.createdAt === run.createdAt && other.id < id)
    })
    if (blocked) return
    try { definitionFor(run) }
    catch (error) {
      cancelWork(run)
      finish(run, 'failed', 'configuration', errorText(error))
      return
    }
    run.owner = owner
    run.recoveries = (run.recoveries || 0) + 1
    if (run.recoveries > MAX_RECOVERIES) {
      cancelWork(run)
      finish(run, 'failed', 'interrupted', 'The Vision mode coordinator was interrupted too often. Inspect the sessions of the last cycle, then start a new run.')
      return
    }
    save(run)
    launch(run)
  })
  const recover = run => {
    if (closing || (run.mode || DEFAULT_MODE) !== host.mode) return false
    if (!abandoned(run)) return true
    store.withWorkspaceLock(run.workspaceId, () => adopt(run.id, run.workspaceId))
    return !active.has(run.id) && store.forWorkspace(run.workspaceId).read(run.id)?.status === 'running'
  }

  const plain = (value, allowed, name) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw store.fail(`${name} must be an object`)
    for (const key of Object.keys(value)) if (!allowed.includes(key)) throw store.fail(`Unknown ${name} field: ${key}`)
  }
  const ownedRun = (id, workspaceId) => {
    const run = store.forWorkspace(workspaceId).read(store.validId(id))
    if (!run || run.workspaceId !== workspaceId || (run.mode || DEFAULT_MODE) !== host.mode) return null
    authorize(run)
    return run
  }
  const recoveryFor = run => seatRecovery(run, id => council(run.workspaceId, 'get', { id }))
  const get = (id, workspaceId) => {
    const run = ownedRun(id, workspaceId)
    if (!run) return null
    const result = store.publicRun(run)
    result.recovery = recoveryFor(run)
    result.resume = resumePoint(run, result.recovery)
    return result
  }
  const list = (workspaceId) => store.forWorkspace(workspaceId).listIds().map(id => ownedRun(id, workspaceId)).filter(Boolean)
    .sort(store.activeFirst).slice(0, 50)
    .map(({ id, workspaceId: workspace, mode, status, phase, cycle, cycleCount, completeVision = false, stopReason, createdAt, endedAt }) => ({
      id, workspaceId: workspace, mode, status, phase, cycle, cycleCount, completeVision, stopReason, createdAt, endedAt,
    }))
  const start = (body, workspaceId, sourceSessionId) => {
    if (closing) throw store.fail('Vision mode is shutting down', 503)
    plain(body, ['id', 'workspaceId', 'sourceSessionId', 'mode', 'direction', 'implementer', 'cycleCount', 'completeVision'], 'vision mode request')
    if (body.workspaceId !== workspaceId) throw store.fail('workspaceId does not match the runtime workspace')
    const id = store.validId(body.id === undefined ? crypto.randomUUID() : body.id)
    const { id: suppliedId, ...request } = body
    const requestKey = canonical(request)
    return store.withWorkspaceLock(workspaceId, () => store.withLock(id, () => {
      const existing = store.read(id)
      if (existing) {
        if (existing.request !== requestKey) throw store.fail('Vision mode run id already used with a different request', 409)
        authorize(existing)
        return store.publicRun(existing)
      }
      if (typeof body.workspaceId !== 'string' || !/^w_[a-zA-Z0-9]+$/.test(body.workspaceId)) throw store.fail('workspaceId must be an existing workspace id')
      const workspace = requireWorkspace(body.workspaceId)
      const mode = body.mode === undefined ? DEFAULT_MODE : body.mode
      if (typeof mode !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(mode)) throw store.fail('mode must be a mode id')
      if (mode !== host.mode) throw store.fail('mode does not match the runtime mode')
      const descriptor = host.assertMode(workspace.id)
      const direction = body.direction === undefined ? '' : typeof body.direction === 'string' ? body.direction.trim() : null
      if (direction === null || direction.length > MAX_ANSWER) throw store.fail(`direction must be text of at most ${MAX_ANSWER} characters`)
      if (!config.harnessMcpUrl) throw store.fail('Vision mode needs the Vision MCP, but HARNESS_MCP_URL is not configured', 409)
      const saved = settings.read()
      const implementer = settings.normalizeImplementer(body.implementer === undefined ? saved.implementer : body.implementer)
      const cycleCount = settings.normalizeCycleCount(body.cycleCount === undefined ? saved.cycleCount : body.cycleCount)
      // An explicit count from an older client still requests a bounded run.
      const completeVision = settings.normalizeCompleteVision(body.completeVision === undefined
        ? body.cycleCount === undefined && saved.completeVision
        : body.completeVision)
      host.assertMode(workspace.id, descriptor, implementer.provider)
      registry.requireMode(workspace, 'agent', { provider: implementer.provider })
      // Membership and the vision are checked again at the start of each cycle.
      resolveMembers(workspace)
      if (!revisions(workspace.id).vision) throw store.fail('This workspace has no vision document yet. Have an agent create it through the Vision MCP first.', 409)
      assertIdle(workspace.id, id)
      const run = {
        id, request: requestKey, owner, workspaceId: workspace.id, mode,
        sourceSessionId: sourceSessionId || require('../../harness/sidebarSource')(body.sourceSessionId, workspace.id, host.writeDir),
        plugin: descriptor.manifest ? { id: descriptor.manifest.id, version: descriptor.manifest.version } : null,
        status: 'running', phase: null, cycle: 1, cycleCount, completeVision, implementer, stopReason: null, questions: [],
        userInput: direction ? [{ cycle: 1, code: 'direction', questions: [], answer: direction, at: Date.now() }] : [],
        cycles: [],
        recoveries: 0, createdAt: Date.now(), pausedAt: null, endedAt: null,
      }
      save(run)
      launch(run)
      return store.publicRun(run)
    }))
  }
  const stop = (id, workspaceId) => {
    const current = ownedRun(id, workspaceId)
    if (!current) throw store.fail('Vision mode run not found', 404)
    if (current.status === 'running') {
      store.requestStop(id)
      active.get(current.id)?.abort()
    }
    if (current.status === 'awaiting_user') store.withLock(id, () => {
      const run = store.forWorkspace(workspaceId).read(id)
      if (run?.status !== 'awaiting_user') return
      run.status = 'stopped'
      run.stopReason = { code: 'stopped', message: 'Stopped by the user while waiting for answers' }
      run.endedAt = Date.now()
      save(run)
    })
    return get(id, workspaceId)
  }
  const restart = (run, retryBody) => {
    run.retries = (run.retries || 0) + 1
    run.stopReason = null
    run.endedAt = null
    run.owner = owner
    run.status = 'running'
    if (retryBody) run.pendingRetry = retryBody
    save(run)
    launch(run)
    return store.publicRun(run)
  }
  const resumeRefresh = run => {
    const cycle = run.cycles.at(-1)
    const { sessionId } = cycle.implementation
    const lock = sessionLock.acquire(sessionId, host.writeDir, { exclusive: true })
    try {
      return delegation.withDeliveryLock(sessionId, () => {
        assertRefreshResume(run, cycle, assertImplementer(run, sessionId))
        // Reopen just this attempt. execute skips the ratified handoff and
        // completed implementation, including after coordinator adoption.
        cycle.endedAt = null
        cycle.outcome = null
        cycle.statusRefresh = { ...newRefresh(), resumed: true }
        return restart(run)
      }, { nonblock: true })
    } finally { lock.release() }
  }
  const retry = (id, body, workspaceId, resume = false) => {
    if (closing) throw store.fail('Vision mode is shutting down', 503)
    return store.withWorkspaceLock(workspaceId, () => store.withLock(id, () => {
      const run = ownedRun(id, workspaceId)
      if (!run) throw store.fail('Vision mode run not found', 404)
      if (active.has(run.id) || store.stopRequested(id)) throw store.fail('This Vision run is active or stopped.', 409)
      const info = recoveryFor(run)
      if (resume) {
        plain(body, ['workspaceId', 'token'], 'vision resume request')
        const point = resumePoint(run, info)
        if (!point || point.workspaceId !== body.workspaceId || point.token !== body.token) {
          throw store.fail('This Vision failure is no longer current or has no safe restart point.', 409)
        }
        assertIdle(workspaceId, run.id, run.updatedAt)
        if (point.step === 'status') return resumeRefresh(run)
        if (canonical(run.cycles.at(-1).revisions.start) !== canonical(revisions(workspaceId))) {
          throw store.fail('The Vision documents have changed. Review the run before retrying failed seats.', 409)
        }
        body = { token: info.token, replacements: [] }
      } else {
        if (!info) throw store.fail('This run has no failed seats to retry', 409)
        assertIdle(workspaceId, run.id)
      }
      const members = retryMembers(run.cycles.at(-1).members, info, body)
      run.retryMembers = resolveMembers(requireWorkspace(workspaceId), members)
      return restart(run, body)
    }))
  }
  // Resumes a paused run once the user has answered. The interrupted cycle is
  // attempted again with fresh reads, fresh briefs, and the answers.
  const answer = (id, body, workspaceId) => {
    if (closing) throw store.fail('Vision mode is shutting down', 503)
    plain(body, ['answer'], 'answer request')
    const text = typeof body.answer === 'string' ? body.answer.trim() : ''
    if (!text || text.length > MAX_ANSWER) throw store.fail(`answer must be nonempty text of at most ${MAX_ANSWER} characters`)
    return store.withWorkspaceLock(workspaceId, () => store.withLock(id, () => {
      const run = ownedRun(id, workspaceId)
      if (!run) throw store.fail('Vision mode run not found', 404)
      if (run.status !== 'awaiting_user') throw store.fail('This Vision mode run is not waiting for user input', 409)
      definitionFor(run)
      assertIdle(run.workspaceId, run.id)
      run.userInput.push({ cycle: run.cycle, code: run.stopReason?.code || null, questions: run.questions, answer: text, at: Date.now() })
      run.questions = []
      run.stopReason = null
      run.pausedAt = null
      run.status = 'running'
      run.owner = owner
      store.clearStop(run.id)
      save(run)
      launch(run)
      return store.publicRun(run)
    }))
  }
  let stopLifecycle = null
  const startLifecycle = () => {
    if (stopLifecycle) return stopLifecycle
    closing = false
    const stopRecovery = store.watch({ active, recover, label: 'Vision mode' })
    stopLifecycle = async () => {
      closing = true
      stopRecovery()
      for (const controller of active.values()) controller.abort()
      await Promise.allSettled([...pending])
      settings.close()
      stopLifecycle = null
    }
    return stopLifecycle
  }

  return {
    startLifecycle,
    launch: (ctx) => {
      host.assertMode(ctx.workspace.id, null, ctx.sourceSession.provider)
      const started = start({
        workspaceId: ctx.workspace.id, mode: host.mode,
        ...(ctx.prompt?.trim() ? { direction: ctx.prompt } : {}),
      }, ctx.workspace.id, ctx.sourceSession.id)
      return { sessionId: ctx.session.id, mode: host.mode, cycleRunId: started.id, status: started.status }
    },
    operations: {
      start: ({ workspace }, body) => start(body, workspace.id),
      get: ({ workspace }, { id }) => get(id, workspace.id),
      list: ({ workspace }) => list(workspace.id),
      stop: ({ workspace }, { id }) => stop(id, workspace.id),
      answer: ({ workspace }, { id, body }) => answer(id, body, workspace.id),
      retry: ({ workspace }, { id, body }) => retry(id, body, workspace.id),
      resume: ({ workspace }, { id, body }) => retry(id, body, workspace.id, true),
    },
  }
}

module.exports = createVisionRuntime
