const fs = require('fs')
const path = require('path')
const config = require('../config')
const paths = require('../store/paths')
const { readJson, writeJson, ensureDir } = require('../store/jsonFile')
const sessionStore = require('../store/sessionStore')
const eventLog = require('../store/eventLog')
const questionStore = require('../store/questionStore')
const steerStore = require('../store/steerStore')
const { errorMessage, formatError } = require('../store/formatError')
const { failureStatus } = require('../store/networkError')
const { runOneTurn } = require('./runTurn')
const registry = require('../registry')
const runLifecycle = require('../store/runLifecycle')

const attachedLogs = new Set()

// Foreground runs tee to the log. Detached runs already inherit log descriptors.
// Writes are synchronous so the last error line is not lost on process.exit.
const attachLog = (sessionId, writeDir) => {
  const file = paths.daemonLog(sessionId, writeDir)
  if (process.env.HARNESS_LOG_FILE === file || attachedLogs.has(file)) return { end: () => {} }
  attachedLogs.add(file)
  ensureDir(path.dirname(file))
  const origOut = process.stdout.write.bind(process.stdout)
  const origErr = process.stderr.write.bind(process.stderr)
  const tee = (chunk, orig, rest) => {
    try {
      fs.appendFileSync(file, chunk)
    } catch {
      // ignore
    }
    return orig(chunk, ...rest)
  }
  process.stdout.write = (chunk, ...rest) => tee(chunk, origOut, rest)
  process.stderr.write = (chunk, ...rest) => tee(chunk, origErr, rest)
  return { end: () => {} }
}

const readControlIntent = (sessionId, writeDir) => {
  const control = readJson(paths.controlFile(sessionId, writeDir), null)
  return control && control.intent ? control.intent : null
}

const clearControl = (sessionId, writeDir) => {
  try {
    fs.rmSync(paths.controlFile(sessionId, writeDir), { force: true })
  } catch {
    // ignore
  }
}

const removePid = (sessionId, writeDir) => {
  try {
    fs.rmSync(paths.daemonPid(sessionId, writeDir), { force: true })
  } catch {
    // ignore
  }
}

// action: 'run' | 'plan' | 'resume'
const runDaemon = async ({ sessionId, runId, action, mode }) => {
  const writeDir = config.writeDir
  const sessionLease = require('../store/sessionLock').acquire(sessionId, writeDir)
  const log = attachLog(sessionId, writeDir)
  const logLine = (msg) => process.stdout.write(`[${new Date().toISOString()}] ${msg}\n`)

  ensureDir(paths.sessionDir(sessionId, writeDir))
  // Steers are only accepted while a daemon pid is live; anything left over
  // belongs to an earlier daemon and must not interrupt this run.
  steerStore.takePending(sessionId, writeDir)
  writeJson(paths.daemonPid(sessionId, writeDir), {
    pid: process.pid, identity: require('../store/sessionLock').identity(), runId, startedAt: Date.now(),
  })

  const session = sessionStore.loadSession(sessionId, writeDir)
  if (!session) {
    logLine(`session not found: ${sessionId}`)
    removePid(sessionId, writeDir)
    process.exit(1)
  }

  let prompt
  try {
    prompt = sessionStore.readRunPrompt(sessionId, runId, writeDir)
  } catch (err) {
    logLine(`could not read prompt file: ${formatError(err)}`)
    removePid(sessionId, writeDir)
    process.exit(1)
  }
  if (prompt == null) {
    logLine(`prompt missing for run ${runId}`)
    removePid(sessionId, writeDir)
    process.exit(1)
  }

  // Plugin runs carry their driver mode, terse flag, and instructions. Built-in
  // modes come from the registry; unknown ones go to the driver as-is.
  const sourceRun = sessionStore.loadRun(sessionId, runId, writeDir)
  const plugin = sourceRun?.plugin || null
  const workspace = registry.sessionWorkspace(session)
  const entry = registry.turnMode(mode, plugin, workspace)
  const driverMode = entry?.base || mode
  const aiArchive = session.internalRole === 'ai-archive'
  const childPlugin = plugin && session.parentRunId && !session.delegationDetached
  if (childPlugin) {
    const current = require('./Harness').childTurnMode(workspace, mode, session.provider)
    registry.assertCompatiblePlugin(plugin, current)
    if (plugin.id !== mode || plugin.base !== current.base) throw new Error(`Child mode registration changed for ${mode}`)
  } else if (plugin?.manifest) {
    registry.assertCompatiblePlugin(plugin, registry.requireMode(workspace, plugin.id, { provider: session.provider }))
  }
  const harnessTools = aiArchive ? [] : registry.toolsFor(workspace, { mode: plugin ? plugin.id : mode, provider: session.provider })

  const startedAt = Date.now()
  const abortController = new AbortController()
  let terminating = false
  let inflight = null
  // Replaced on every steer so questions from the interrupted step are cancelled.
  let questionAbort = new AbortController()

  // ask_user callback surfaced to the driver's custom tool.
  const askUser = async (question, { signal } = {}) => {
    // Provider stream resumes replay the pending tool call; reuse its question.
    const existing = questionStore.findPending(sessionId, runId, question.question, writeDir)
    const q = existing || { ...question, runId }
    const segmentSignal = questionAbort.signal
    if (!existing) {
      questionStore.writeQuestion(sessionId, q, writeDir)
      eventLog.append(sessionId, { type: 'question', ...q }, writeDir)
    }
    sessionStore.updateSession(sessionId, { status: 'awaiting_input' }, writeDir)
    logLine(`awaiting answer for question ${q.id}`)
    let answer
    try {
      answer = await questionStore.awaitAnswer(sessionId, q.id, writeDir, {
        signal: abortController.signal,
        signals: signal ? [signal, segmentSignal] : [segmentSignal],
      })
    } finally {
      if (!abortController.signal.aborted) sessionStore.updateSession(sessionId, { status: 'running' }, writeDir)
    }
    eventLog.append(sessionId, { type: 'status', status: 'running', runId }, writeDir)
    return answer
  }

  let capturedPlan = null
  const onEvent = (event) => {
    if (entry?.savePlan && event.type === 'tool_call' &&
      ['createplan', 'exitplanmode'].includes(String(event.name || '').toLowerCase()) &&
      typeof event.input?.plan === 'string') capturedPlan = event.input.plan
    eventLog.append(sessionId, { ...event, runId }, writeDir)
  }

  let parentWatch = null
  let exiting = false
  const finalize = (patch, sessionStatus, exitCode, sessionExtra = {}) => {
    if (exiting) return
    exiting = true
    parentWatch?.abort()
    try { require('./delegation').closeRun(sessionId, runId) }
    catch (err) { logLine(`child cleanup failed: ${formatError(err)}`) }
    try {
      sessionStore.updateRun(sessionId, runId, { endedAt: Date.now(), ...patch }, writeDir)
      questionStore.cancelPending(sessionId, runId, writeDir)
      if (sessionStatus) {
        sessionStore.updateSession(sessionId, {
          status: sessionStatus,
          ...(aiArchive ? { archived: true } : {}),
          pushCompletionRunId: !aiArchive && patch.status === 'completed' ? runId : null,
          ...sessionExtra,
        }, writeDir)
      }
      clearControl(sessionId, writeDir)
      removePid(sessionId, writeDir)
    } catch (err) {
      logLine(`finalize failed: ${formatError(err)}`)
    }
    log.end()
    sessionLease.release()
    require('./agentEvents').notifyFinish(sessionId, runId, writeDir)
    // Deliver from the saved runs after unlocking, even if lifecycle events
    // are missed. Recover this session too when its children finished first.
    Promise.resolve()
      .then(() => !aiArchive && require('./delegation').recover({
        sessionIds: [sessionId, session.parentSessionId].filter(Boolean),
      }))
      .catch(err => logLine(`child recovery failed: ${formatError(err)}`))
      .then(() => !aiArchive && require('./epicScheduler').wake({ sessionId, runId }))
      .catch(err => logLine(`epic recovery failed: ${formatError(err)}`))
      .then(() => Promise.all([runLifecycle.flush(writeDir), require('../store/questionLifecycle').flush(writeDir)]
        .map(pending => pending.catch(err => {
          logLine(`lifecycle publication failed: ${formatError(err)}`)
        }))))
      .finally(() => process.exit(exitCode))
  }

  const fail = (err, label, exitCode, patch = {}) => {
    const message = errorMessage(err)
    const status = failureStatus(err)
    logLine(`${label}${status === 'disconnected' ? ' (network lost)' : ''}: ${formatError(err)}`)
    try {
      onEvent({ type: 'error', message, stack: err?.stack })
    } catch {
      // keep going so the session is not left running
    }
    finalize({ ...patch, status, error: message }, status, exitCode, { lastError: { message, runId, at: Date.now() } })
  }

  // Provider sockets can reject outside the awaited chain when the network drops.
  process.on('uncaughtException', (err) => fail(err, 'crashed', 2))
  process.on('unhandledRejection', (reason) => fail(reason, 'crashed', 2))

  const onSignal = async () => {
    if (terminating) return
    terminating = true
    try { require('./delegation').stopChildren(sessionId, runId) }
    catch (err) { logLine(`child cleanup failed: ${formatError(err)}`) }
    const intent = readControlIntent(sessionId, writeDir) || 'paused'
    logLine(`received signal, intent=${intent}`)
    abortController.abort()
    if (inflight && typeof inflight.cancel === 'function') {
      await inflight.cancel()
    }
  }
  if (readControlIntent(sessionId, writeDir)) onSignal().catch(err => fail(err, 'stop failed', 2))
  if (session.parentRunId) {
    const parent = session.parentSessionId
    parentWatch = new AbortController()
    require('./lifecycleWait').waitForChange({
      signal: parentWatch.signal,
      files: [paths.sessionFile(parent, writeDir), paths.runFile(parent, session.parentRunId, writeDir),
        paths.daemonPid(parent, writeDir), paths.sessionFile(sessionId, writeDir)],
      optional: [path.join(paths.sessionDir(parent, writeDir), 'delegation')],
    }, retry => {
      if (exiting || terminating || sessionStore.loadSession(sessionId, writeDir)?.delegationDetached) return true
      const delegation = require('./delegation')
      const workflow = session.childKind === 'workflow'
      const allowed = workflow ? delegation.workflowAllowed : delegation.parentAllowed
      if (!allowed(parent, session.parentRunId)) {
        writeJson(paths.controlFile(sessionId, writeDir), { intent: 'stop', at: Date.now() })
        onSignal().catch(err => fail(err, 'parent cleanup failed', 2))
        return true
      }
      // A workflow controller can die without updating its pid record.
      if (workflow) retry(Date.now() + 1000)
    }).catch(err => fail(err, 'parent watch failed', 2))
  }
  process.on('SIGTERM', onSignal)
  process.on('SIGINT', onSignal)

  if (!terminating) sessionStore.updateSession(sessionId, { status: 'running' }, writeDir)
  let started = false
  let result
  try {
    if (session.parentRunId && !terminating) require('./delegation').assertChildRun(session, driverMode)
    if (!terminating && (sourceRun?.mode === 'epic' || session.kanbanTask?.runId === runId)) {
      await require('./kanbanProgress').start(session, sourceRun, prompt)
    }
    // Register the worker and its running status before snapshot work can block.
    if (!terminating && !aiArchive && !require('./internalReadOnly').isReadOnly(session) && !['kanban-assistant', 'speech-rewrite'].includes(session.internalRole) && entry?.snapshot && (!session.parentRunId || session.childKind === 'workflow' || session.delegationDetached)) {
      const cwd = require('../store/workspaceStore').resolveSessionCwd(session, writeDir)
      try {
        const snap = require('../store/gitSnapshot').snapshotIfGitRepo(cwd, {
          message: `harness: snapshot before ${action} ${runId}`,
          onProgress: logLine,
        })
        logLine(snap.committed ? `git snapshot ${snap.hash} in ${cwd}` : `git snapshot skipped: ${snap.reason}`)
      } catch (err) {
        logLine(`warning: git snapshot failed; continuing run: ${formatError(err)}`)
      }
    }
    const epicOptions = { session, run: sourceRun, writeDir, signal: abortController.signal }
    const preparing = sourceRun?.mode === 'epic' && plugin?.id === 'epic'
    const epicId = preparing && require('./epicExecutionStore').preparationEpicId(plugin.options?.prompt || prompt)
    const preparation = epicId && !terminating
      ? await require('./epicCoordinator').prepare({ ...epicOptions, epicId }) : null
    const review = session.epicJob ? require('./epicWorkerReview').createWorkerReview(epicOptions)
      : preparing ? await require('./epicBlockers').createReview({
        ...epicOptions, epicId, reviewPlan: preparation?.reviewPlan,
        askUser: harnessTools.includes('ask_user') ? askUser : null,
      }) : null
    const providerQuestion = (question, options) => {
      if (session.epicJob && question.kind !== 'approval') {
        throw new Error('Return a blocked ticket handoff with the question for Council review.')
      }
      if (review?.hasBlockers() && question.kind !== 'approval') {
        throw new Error('Use the epic_blocker response for prior blockers. Only Council can refer them to the user.')
      }
      if (preparation && question.kind !== 'approval') {
        throw new Error('Use kanban_add_blocker on the affected card for Council review before escalation.')
      }
      return askUser(question, options)
    }
    const turn = await runOneTurn({
      session,
      runId,
      writeDir,
      action,
      mode: entry || driverMode,
      prompt,
      images: sourceRun?.images,
      promptProvenance: sourceRun?.promptProvenance,
      outputSchema: sourceRun?.outputSchema,
      ...(session.epicBlockerCouncil ? { delegationEligible: false } : {}),
      ...(['session-summarizer', 'harness-briefing'].includes(session.internalRole) ? {
        tools: [],
        delegationEligible: false,
      } : {}),
      onEvent,
      askUser: aiArchive || session.epicBlockerCouncil ? undefined : providerQuestion,
      harnessTools: session.epicBlockerCouncil ? [] : harnessTools,
      epicReview: review,
      epicIndex: preparation?.index,
      signal: abortController.signal,
      steering: aiArchive || ['session-summarizer', 'harness-briefing', 'harness-briefing-prune', 'kanban-assistant', 'speech-rewrite'].includes(session.internalRole) ? undefined : {
        watch: (onSteer) => steerStore.watch(sessionId, writeDir, onSteer),
        take: () => steerStore.takePending(sessionId, writeDir),
        onSteer: () => {
          logLine('steer received, interrupting current step')
          questionAbort.abort()
          questionAbort = new AbortController()
        },
      },
      onPromptRewrite: (text, promptProvenance) => {
        sessionStore.writeRunPrompt(sessionId, runId, text, writeDir)
        sessionStore.updateRun(sessionId, runId, { promptProvenance }, writeDir)
      },
      onInflight: (next) => {
        inflight = next
        if (next) sessionStore.updateRun(sessionId, runId, { providerRunId: next.providerRunId || next.runId }, writeDir)
      },
      onCreated: (providerAgentId) => {
        // A summary request does not deliver queued input to the receiving
        // agent. Claim that input only once the destination is available.
        const queuedMessage = !started && sourceRun?.queuedMessage
        started = true
        logLine(
          session.providerAgentId
            ? `resuming agent ${session.providerAgentId}`
            : `creating ${session.provider} agent (model=${session.model || 'default'})`,
        )
        sessionStore.updateSession(
          sessionId,
          {
            providerAgentId: providerAgentId || session.providerAgentId,
            providerUsage: session.providerAgentId ? session.providerUsage : null,
            status: 'running',
            lastError: null,
          },
          writeDir,
        )
        sessionStore.updateRun(sessionId, runId, {
          pid: process.pid, status: 'running', providerAgentId,
          ...(queuedMessage ? { queuedMessage: { ...queuedMessage, attemptStartedAt: Date.now() } } : {}),
        }, writeDir)
        eventLog.append(sessionId, { type: 'status', status: 'running', runId }, writeDir)
      },
    })
    result = { ...turn.result, ...(capturedPlan ? { plan: capturedPlan } : {}) }
    if (preparation && !terminating && !result.error && ['completed', 'finished'].includes(result.status)) {
      result.result = await preparation.finish(result.result)
      result.status = 'completed'
    }
    sessionStore.updateRun(sessionId, runId, {
      transcriptStatus: result.transcriptStatus, transcriptError: result.transcriptError,
      ...(result.plan ? { plan: result.plan } : {}),
    }, writeDir)
    if (result.providerUsage) sessionStore.updateSession(sessionId, { providerUsage: result.providerUsage }, writeDir)
  } catch (err) {
    fail(err, `${started ? 'run' : 'startup'} failed`, started ? 2 : 1)
    return
  }

  const durationMs = result.durationMs || Date.now() - startedAt

  if (entry?.savePlan && (result.plan || result.result)) {
    sessionStore.writePlan(sessionId, runId, String(result.plan || result.result), writeDir)
  }

  sessionStore.addToTotals(sessionId, { runId, usage: result.usage, durationMs }, writeDir)

  if (terminating || result.status === 'cancelled') {
    const intent = readControlIntent(sessionId, writeDir) || 'paused'
    logLine(`terminated (${intent})`)
    finalize(
      { status: 'cancelled', usage: result.usage, durationMs, result: result.result },
      intent === 'stop' ? 'stopped' : 'paused',
      0,
    )
    return
  }

  // Cursor reports a successful run as finished, Claude as completed.
  if (aiArchive && (!['finished', 'completed'].includes(result.status) || result.error)) {
    fail(result.error || `Unexpected AI archive status: ${result.status}`, 'AI archive failed', 2, { usage: result.usage, durationMs })
    return
  }

  if (result.status === 'error') {
    fail(result.error, 'run errored', 2, { usage: result.usage, durationMs, result: result.result })
    return
  }

  const failAfterRun = (err, label) => {
    const message = errorMessage(err)
    logLine(`${label}: ${formatError(err)}`)
    onEvent({ type: 'error', message, stack: err?.stack })
    finalize(
      { status: 'error', usage: result.usage, durationMs, error: message, result: result.result },
      'error',
      2,
      { lastError: { message, runId, at: Date.now() } },
    )
  }

  let handoff = {}
  // Legacy bundled runs have no descriptor. Resolve them through the same
  // completion hook as new runs; old handoff targets become ordinary options.
  if (plugin || entry?.kind === 'plugin') {
    const id = plugin?.id || entry.id
    try {
      const harness = workspace && registry.makeHarnessApi(workspace, session)
      const def = workspace && registry.requireMode(workspace, id, { harness, provider: session.provider })
      if (!def) throw new Error(`plugin mode ${id} is unavailable`)
      registry.assertCompatiblePlugin(plugin, def)
      if (def.onComplete) {
        const sourceSessionId = plugin?.sourceSessionId || (def.newSession ? session.sourceSessionId : session.id)
        const sourceSession = sourceSessionId && sourceSessionId !== session.id
          ? harness.sessions.inspect(sourceSessionId) : session
        const options = plugin?.options || (sourceRun?.handoff ? {
          provider: sourceRun.handoff.provider, model: sourceRun.handoff.model, targetMode: sourceRun.handoff.mode,
        } : {})
        const completion = await def.onComplete({
          workspace, session, sourceSession, runId, prompt,
          promptProvenance: sourceRun?.promptProvenance, options,
        }, result, harness)
        if (completion?.continuation) {
          const next = completion.continuation
          onEvent({ type: 'handoff', session: next.session, handoffRunId: next.run.id })
          handoff = { handoffSessionId: next.session.id, handoffRunId: next.run.id }
        }
      }
    } catch (err) {
      failAfterRun(err, `${id} onComplete failed`)
      return
    }
  }

  logLine(`run finished: ${result.status}`)
  let waiting = false
  try { waiting = require('./delegation').hasPendingChildren(sessionId) }
  catch (err) { logLine(`child check failed: ${formatError(err)}`) }
  finalize(
    { status: 'completed', usage: result.usage, durationMs, result: result.result, ...handoff },
    waiting ? 'subagent' : 'idle',
    0,
  )
}

module.exports = { runDaemon, attachLog, readControlIntent, clearControl, removePid }
