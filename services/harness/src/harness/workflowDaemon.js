const config = require('../config')
const store = require('../store/sessionStore')
const registry = require('../registry')
const paths = require('../store/paths')
const sessionLock = require('../store/sessionLock')
const { writeJson } = require('../store/jsonFile')
const { failureStatus } = require('../store/networkError')
const { errorMessage } = require('../store/formatError')

// Only process/run lifecycle lives here. The plugin owns all workflow decisions.
const runWorkflowDaemon = async ({ sessionId, mode, resume = false }) => {
  const session = store.loadSession(sessionId, config.writeDir)
  if (!session) throw new Error(`session not found: ${sessionId}`)
  const workspace = registry.sessionWorkspace(session)
  const entry = registry.requireMode(workspace, mode, { provider: session.provider })
  registry.assertCompatiblePlugin(session.workflowPlugin, entry)
  const workflow = require('./pipelineDaemon').workflowFor(entry)
  if (!workspace) throw new Error(`${mode}: workflows need a workspace`)
  const lease = sessionLock.acquire(sessionId, config.writeDir)
  const { attachLog, readControlIntent, clearControl, removePid } = require('./daemon')
  const log = attachLog(sessionId, config.writeDir)
  const api = registry.makeHarnessApi(workspace, session)
  const prepared = require('./pluginWorkflow').context(session, mode, resume, api)
  const controller = new AbortController()
  let run
  let failed = null
  const cancel = () => {
    controller.abort()
    if (run) api.workflows.stopChildren(sessionId, run.id)
  }
  try {
    run = store.createRun(sessionId, {
      mode, prompt: prepared.prompt, promptProvenance: prepared.promptProvenance,
      plugin: registry.turnDescriptor(entry),
    }, config.writeDir)
    store.updateRun(sessionId, run.id, { pid: process.pid, workflow: true }, config.writeDir)
    writeJson(paths.daemonPid(sessionId, config.writeDir), {
      pid: process.pid, identity: sessionLock.identity(), kind: mode, runId: run.id, startedAt: Date.now(),
    })
    store.updateSession(sessionId, { status: 'running', workflowPending: true, lastError: null }, config.writeDir)
    process.on('SIGTERM', cancel)
    process.on('SIGINT', cancel)
    if (readControlIntent(sessionId, config.writeDir)) cancel()
    if (!controller.signal.aborted) {
      await workflow.execute({ ...prepared, runId: run.id, signal: controller.signal }, api)
    }
  } catch (error) {
    failed = error
  } finally {
    process.removeListener('SIGTERM', cancel)
    process.removeListener('SIGINT', cancel)
    try {
      const cancelled = controller.signal.aborted
      const intent = readControlIntent(sessionId, config.writeDir)
      const status = cancelled ? (intent === 'stop' ? 'stopped' : 'paused') : failed ? failureStatus(failed) : 'finished'
      const lastError = failed && !cancelled ? { message: errorMessage(failed), at: Date.now() } : null
      if (run) {
        if (status !== 'finished') api.workflows.stopChildren(sessionId, run.id)
        store.updateRun(sessionId, run.id, {
          status: cancelled ? 'cancelled' : failed ? status : 'completed',
          endedAt: Date.now(), error: lastError?.message || null,
        }, config.writeDir)
      }
      store.updateSession(sessionId, { status, workflowPending: status !== 'finished', lastError }, config.writeDir)
      if (lastError) require('../store/eventLog').append(sessionId, { type: 'error', runId: run?.id, ...lastError }, config.writeDir)
    } finally {
      clearControl(sessionId, config.writeDir)
      removePid(sessionId, config.writeDir)
      log.end()
      lease.release()
      require('./agentEvents').notifyFinish(sessionId, run?.id, config.writeDir)
      const outcomes = await Promise.allSettled([
        require('../store/runLifecycle').flush(config.writeDir),
        require('../store/questionLifecycle').flush(config.writeDir),
      ])
      for (const outcome of outcomes) {
        if (outcome.status === 'rejected') process.stderr.write(`Workflow lifecycle publication failed: ${errorMessage(outcome.reason)}\n`)
      }
    }
  }
  if (failed && !controller.signal.aborted) throw failed
}

module.exports = { runWorkflowDaemon }
