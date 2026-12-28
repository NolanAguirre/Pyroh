const path = require('path')
const { fork } = require('child_process')
const config = require('../config')
const { createRunLifecycleConsumer } = require('../harness/runLifecycleConsumer')
const { createLifecycleJobs } = require('./lifecycleJobs')
const { apiEvents, createAgentEvents } = require('../harness/agentEvents')
const epicScheduler = require('../harness/epicScheduler')
const kanbanProgress = require('../harness/kanbanProgress')
const transport = require('../harness/spawnConfig')
const { archiveEmptyChats, FIVE_MINUTES } = require('../store/emptyChats')

// Internal worker, not another service: it shares configuration and dies when
// the API's IPC channel closes. Agent daemons retain their existing lifecycle.
const startMaintenance = ({ onReconciled = () => {} } = {}) => {
  let stopWorker = null
  let retry = null
  let stopped = false
  const launch = () => {
    if (stopped) return
    const worker = fork(path.join(__dirname, 'maintenance.js'), [], {
      env: { ...process.env, HARNESS_MAINTENANCE_WORKER: '1' },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    })
    let detached = false
    const onMessage = message => {
      if (detached || stopped) return
      const { type, sessionId, runId } = message || {}
      if (type === 'reconciled' || type === 'reconnect') {
        if (type === 'reconciled') onReconciled()
        apiEvents.emit('reconcile')
      } else if ((type === 'idle' || type === 'finish') && sessionId) {
        apiEvents.emit(type, { sessionId, runId })
      }
    }
    const detach = () => {
      detached = true
      stopWorker = null
      worker.off('message', onMessage)
      worker.off('disconnect', restart)
      worker.off('exit', onExit)
      worker.off('error', onError)
      if (worker.connected) worker.disconnect()
      if (stopped) worker.kill('SIGTERM')
    }
    const restart = () => {
      if (detached || stopped) return
      detach()
      apiEvents.emit('reconcile')
      retry = setTimeout(launch, 1000)
    }
    const onExit = (code, signal) => {
      process.stderr.write(`maintenance worker exited (${signal || code}), restarting\n`)
      restart()
    }
    const onError = err => {
      process.stderr.write(`maintenance worker: ${err.message}\n`)
      restart()
    }
    stopWorker = detach
    worker.on('message', onMessage)
    worker.once('disconnect', restart)
    worker.once('error', onError)
    worker.once('exit', onExit)
  }
  launch()
  return () => {
    stopped = true
    clearTimeout(retry)
    stopWorker?.()
  }
}

const runMaintenance = () => {
  let markReconciled
  let seeded = false
  const initiallyReconciled = new Promise(resolve => { markReconciled = resolve })
  const agentEvents = createAgentEvents(config.writeDir)
  const stopEpics = epicScheduler.listen(agentEvents)
  const jobs = createLifecycleJobs()
  const intervals = []
  let stopping = false
  // IPC is a best-effort hint. A disconnected API must never fail a
  // maintenance listener or change the broker acknowledgement path.
  const reportSend = error => {
    if (error && !stopping && process.connected) process.stderr.write(`maintenance IPC: ${error.message}\n`)
  }
  const send = message => {
    if (stopping || !process.connected) return
    try { process.send(message, reportSend) }
    catch (error) { reportSend(error) }
  }
  const forward = type => ({ sessionId, runId }) => {
    send({ type, sessionId, runId })
  }
  // Each job owns a process-local guard; durable claims remain scoped to the
  // particular session or delivery being changed.
  const schedule = (name, interval, task) => {
    let running = false
    const run = async () => {
      if (running || stopping) return
      running = true
      const started = Date.now()
      try { await task() }
      catch (err) { process.stderr.write(`${name}: ${err.message}\n`) }
      finally {
        running = false
        const elapsed = Date.now() - started
        if (elapsed > 1000) process.stderr.write(`${name}: ${elapsed}ms\n`)
      }
    }
    run()
    intervals.push(setInterval(run, interval))
  }
  const lifecycle = createRunLifecycleConsumer({
    transport, name: 'harness-parent-lifecycle',
    onEvent: async event => {
      require('../store/promptAutomations').enqueueEvent(event, 'run', config.writeDir)
      if (event.type === 'started' || event.scope === 'step') return
      await initiallyReconciled
      await agentEvents.finish(event)
    },
    onReconnect: async () => {
      await initiallyReconciled
      if (stopping) return
      send({ type: 'reconnect' })
      await require('../harness/delegation').recover()
      await epicScheduler.pump()
      jobs.recover()
    },
  })
  const questions = require('../harness/questionLifecycleConsumer').createQuestionLifecycleConsumer({
    transport, name: 'harness-prompt-automation-questions',
    onEvent: async event => require('../store/promptAutomations').enqueueEvent(event, 'question', config.writeDir),
  })
  const spawn = require('../harness/spawnTransport').createSpawnLifecycleConsumer()
  const outbox = require('../harness/lifecyclePublisher').createLifecycleOutboxPublisher({
    transport, storage: require('../distributed/storage').createLifecycleStorage({ writeDir: config.writeDir }),
  })
  const { writeDir } = config
  jobs.register('automations', () => require('../store/promptAutomations').pump(writeDir))
  jobs.register('runs', () => require('../store/runLifecycle').flush(writeDir))
  jobs.register('questions', () => require('../store/questionLifecycle').flush(writeDir))
  jobs.register('outbox', async retryAt => {
    try { await outbox.flush() }
    finally { retryAt(outbox.status().retryAt) }
  })
  const runAfter = jobs.register('run-after', retryAt => require('../harness/runAfter').pump(retryAt))
  const sessionSummaries = require('../harness/sessionSummaries')
  const summaries = jobs.register('summaries', retryAt => sessionSummaries.pump(retryAt, summaryQueue))
  const summaryQueue = config.summaryProvider === 'agent' ? null : require('../../../deepseek').createQueue({
    provider: config.summaryProvider,
    enabled: sessionSummaries.briefingAgentsEnabled,
    wake: summaries,
  })
  const push = jobs.register('push', retryAt => require('../store/pushNotifications').pump(writeDir, retryAt))
  const completions = jobs.register('completions', async retryAt => {
    await require('../harness/completionNotifications').pump(retryAt)
    push()
  })
  const messages = jobs.register('messages', async retryAt => {
    await require('../harness/queuedMessages').pump(retryAt)
    completions()
  })
  const briefing = jobs.register('briefing', retryAt => {
    const service = require('../harness/briefing')
    service.pump(retryAt)
    service.pumpPrune(retryAt)
  })
  const cancellations = new Map()
  const cancelChildren = jobs.register('cancellations', async retryAt => {
    const due = []
    for (const [id, cancellation] of cancellations) {
      if (cancellation.at > Date.now()) retryAt(cancellation.at)
      else {
        cancellations.delete(id)
        due.push(cancellation.parent)
      }
    }
    if (due.length) await require('../harness/delegation').recover({ sessionIds: due })
  })
  const resume = async ({ sessionId, parentSessionId }) => {
    await initiallyReconciled
    if (stopping) return
    const session = require('../store/sessionStore').loadSession(sessionId, writeDir)
    const parent = parentSessionId || session?.parentSessionId
    if (session?.kanbanTask) {
      kanbanProgress.onIdle(session)?.catch(error => process.stderr.write(`Kanban task ${session.kanbanTask.itemId}: ${error.message}\n`))
    }
    if (parent && session?.stopRequestedAt && session.stopRequestedAt + 10000 >= Date.now()) {
      const at = session.stopRequestedAt + 10001
      cancellations.set(sessionId, { at, parent })
      cancelChildren()
    }
    try {
      await require('../harness/delegation').recover({ sessionIds: [...new Set([sessionId, parent].filter(Boolean))] })
    } finally {
      runAfter()
      messages()
      briefing()
      summaries()
    }
  }
  const onWork = ({ name, sessionId }) => {
    if (name === 'delivery' && sessionId) return resume({ sessionId })
    jobs.wake(name)
  }
  const listeners = [
    agentEvents.onWork(onWork), agentEvents.onIdle(resume), agentEvents.onFinish(resume),
    agentEvents.onIdle(forward('idle')), agentEvents.onFinish(forward('finish')),
  ]
  summaryQueue?.start()
  spawn.start()
  questions.start()
  lifecycle.start()
  const shutdown = () => {
    if (stopping) return
    stopping = true
    markReconciled()
    for (const timer of intervals) clearInterval(timer)
    for (const unsubscribe of listeners) unsubscribe()
    jobs.stop()
    summaryQueue?.stop()
    cancellations.clear()
    stopEpics()
    agentEvents.stop()
    Promise.all([lifecycle.stop(), questions.stop(), spawn.stop(), outbox.stop()]).finally(() => process.exit(0))
  }
  process.once('disconnect', shutdown)
  process.once('SIGTERM', shutdown)
  schedule('distributed runtime', 5000, async () => {
    const runtime = require('../distributed/flag').load('runtime')
    if (runtime !== null) await runtime.tick()
  })
  schedule('session index reconcile', 60000, async () => {
    await require('../store/sessionIndex').reconcile(config.writeDir)
    if (stopping) return
    agentEvents.start()
    markReconciled()
    send({ type: 'reconciled' })
    // Repair durable queues on startup and after a missed filesystem or
    // broker event. Ordinary dispatch is driven by the listeners above.
    jobs.recover()
    await require('../harness/delegation').recover()
    // Restore work on startup and recover silent crashes or missed delivery
    // when the session index is repaired.
    if (seeded) await epicScheduler.recover()
    else {
      seeded = true
      await epicScheduler.pump()
    }
  })
  schedule('archive empty chats', FIVE_MINUTES, async () => {
    await initiallyReconciled
    if (!stopping) await archiveEmptyChats(writeDir)
  })
  schedule('Cursor usage recovery', 60000, async () => {
    await initiallyReconciled
    await require('../store/cursorUsageRecovery').recoverAll()
  })
}

if (require.main === module) runMaintenance()

module.exports = { startMaintenance }
