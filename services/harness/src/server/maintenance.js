const path = require('path')
const { fork } = require('child_process')
const config = require('../config')
const { createRunLifecycleConsumer } = require('../harness/runLifecycleConsumer')
const { createAgentEvents } = require('../harness/agentEvents')
const epicScheduler = require('../harness/epicScheduler')
const transport = require('../harness/spawnConfig')

// Internal worker, not another service: it shares configuration and dies when
// the API's IPC channel closes. Agent daemons retain their existing lifecycle.
const startMaintenance = ({ onReconciled = () => {} } = {}) => {
  let child = null
  let retry = null
  let stopped = false
  const launch = () => {
    if (stopped) return
    const worker = fork(path.join(__dirname, 'maintenance.js'), [], {
      env: { ...process.env, HARNESS_MAINTENANCE_WORKER: '1' },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    })
    child = worker
    worker.on('message', message => {
      if (message?.type === 'reconciled') onReconciled()
    })
    const restart = () => {
      if (child !== worker) return
      child = null
      if (!stopped) retry = setTimeout(launch, 1000)
    }
    worker.once('error', err => {
      process.stderr.write(`maintenance worker: ${err.message}\n`)
      restart()
    })
    worker.once('exit', (code, signal) => {
      if (!stopped) process.stderr.write(`maintenance worker exited (${signal || code}); restarting\n`)
      restart()
    })
  }
  launch()
  return () => {
    stopped = true
    clearTimeout(retry)
    if (child?.connected) child.disconnect()
    child?.kill('SIGTERM')
    child = null
  }
}

const runMaintenance = () => {
  let markReconciled
  let seeded = false
  const initiallyReconciled = new Promise(resolve => { markReconciled = resolve })
  const agentEvents = createAgentEvents(config.writeDir)
  const stopEpics = epicScheduler.listen(agentEvents)
  // Each job owns a process-local guard; durable claims remain scoped to the
  // particular session or delivery being changed.
  const schedule = (name, interval, task) => {
    let running = false
    const run = async () => {
      if (running) return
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
    setInterval(run, interval)
  }
  const lifecycle = createRunLifecycleConsumer({
    transport, name: 'harness-parent-lifecycle',
    onEvent: async event => {
      require('../store/promptAutomations').enqueueEvent(event, 'run', config.writeDir)
      if (event.type === 'started' || event.scope === 'step') return
      await initiallyReconciled
      agentEvents.finish(event)
      await require('../harness/delegation').recover({
        sessionIds: [...new Set([event.sessionId, event.parentSessionId].filter(Boolean))],
      })
    },
    onReconnect: async () => {
      await initiallyReconciled
      await require('../harness/delegation').recover()
      await epicScheduler.pump()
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
  spawn.start()
  questions.start()
  lifecycle.start()
  process.once('disconnect', () => {
    stopEpics()
    agentEvents.stop()
    Promise.all([lifecycle.stop(), questions.stop(), spawn.stop(), outbox.stop()]).finally(() => process.exit(0))
  })
  schedule('prompt automations', 1000, () => require('../store/promptAutomations').pump(config.writeDir))
  schedule('distributed lifecycle publish', 1000, () => outbox.flush())
  schedule('distributed runtime', 5000, async () => {
    const runtime = require('../distributed/flag').load('runtime')
    if (runtime !== null) await runtime.tick()
  })
  schedule('run lifecycle publish', 1000, () => require('../store/runLifecycle').flush(config.writeDir))
  schedule('question lifecycle publish', 1000, () => require('../store/questionLifecycle').flush(config.writeDir))
  schedule('session index reconcile', 60000, async () => {
    await require('../store/sessionIndex').reconcile(config.writeDir)
    agentEvents.start()
    markReconciled()
    if (process.connected) process.send({ type: 'reconciled' })
    // Restore work on startup and recover silent crashes or missed delivery
    // when the session index is repaired.
    if (seeded) await epicScheduler.recover()
    else {
      seeded = true
      await epicScheduler.pump()
    }
  })
  schedule('child recovery', 5000, async () => {
    await initiallyReconciled
    await require('../harness/delegation').recover()
  })
  schedule('run after', 1000, () => require('../harness/runAfter').pump())
  schedule('idle notifications', 5000, async () => {
    await initiallyReconciled
    await require('../store/pushNotifications').pump(config.writeDir)
  })
  schedule('completion notifications', 5000, async () => {
    await initiallyReconciled
    await require('../harness/completionNotifications').pump()
  })
  schedule('queued messages', 1000, () => require('../harness/queuedMessages').pump())
  schedule('session summaries', 30000, async () => {
    await initiallyReconciled
    await require('../harness/sessionSummaries').pump()
  })
  schedule('briefing', 1000, async () => {
    await initiallyReconciled
    require('../harness/briefing').pump()
    require('../harness/briefing').pumpPrune()
  })
  schedule('Cursor usage recovery', 60000, async () => {
    await initiallyReconciled
    await require('../store/cursorUsageRecovery').recoverAll()
  })
}

if (require.main === module) runMaintenance()

module.exports = { startMaintenance }
