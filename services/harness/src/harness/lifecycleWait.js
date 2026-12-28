const fs = require('node:fs')
const path = require('node:path')

// Run-less exits and reconnects can only request another inspection. The
// same serialized read decides completion for IPC, file and timer wakes.
const listenForSession = (sessionId, runId, wake) => {
  const { apiEvents } = require('./agentEvents')
  const changed = event => {
    if (!runId || !event.runId || event.runId === runId) wake()
  }
  const offIdle = apiEvents.onIdle(changed, sessionId)
  const offFinish = apiEvents.onFinish(changed, sessionId)
  const offReconcile = apiEvents.onReconcile(wake)
  return () => {
    offIdle()
    offFinish()
    offReconcile()
  }
}

// Watch the containing directory because records are atomically replaced.
// Install before the initial read and remember changes during async reads.
const waitForChange = async ({ files = [], directories = [], optional = [], signal, sessionId, runId }, inspect) => {
  const watchers = new Map()
  const targets = new Map()
  for (const file of files) {
    const dir = path.dirname(file)
    if (!targets.has(dir)) targets.set(dir, new Set())
    targets.get(dir).add(path.basename(file))
  }
  for (const dir of directories) targets.set(dir, null)
  for (const dir of optional) {
    const parent = path.dirname(dir)
    if (!targets.has(parent)) targets.set(parent, new Set())
    targets.get(parent)?.add(path.basename(dir))
  }
  let pending = false
  let resume
  let timer
  const wake = () => {
    pending = true
    resume?.()
  }
  const listen = (dir, names) => {
    if (watchers.has(dir)) return
    try {
      const watcher = fs.watch(dir, (_, name) => {
        if (!name || (names ? names.has(name) : name.endsWith('.json') && !name.startsWith('.'))) wake()
      })
      watchers.set(dir, watcher)
      watcher.on('error', () => {
        watcher.close()
        watchers.delete(dir)
        wake()
      })
    } catch (error) {
      if (error.code !== 'ENOENT') process.stderr.write(`Lifecycle watch: ${error.message}\n`)
    }
  }
  signal?.addEventListener('abort', wake)
  const unsubscribe = sessionId ? listenForSession(sessionId, runId, wake) : null
  try {
    while (true) {
      pending = false
      for (const dir of optional) {
        if (!targets.has(dir) && fs.existsSync(dir)) targets.set(dir, null)
      }
      for (const [dir, names] of targets) listen(dir, names)
      // A killed owner may leave no final write. Deadlines and shorter
      // launch/lease grace periods take precedence over crash recovery.
      let next = Date.now() + (watchers.size === targets.size ? 30000 : 1000)
      const result = await inspect(at => { next = Math.min(next, at) })
      if (result !== undefined) return result
      if (pending) continue
      await new Promise(resolve => {
        resume = resolve
        timer = setTimeout(wake, Math.max(1, next - Date.now()))
      })
      clearTimeout(timer)
      resume = null
    }
  } finally {
    unsubscribe?.()
    clearTimeout(timer)
    signal?.removeEventListener('abort', wake)
    for (const watcher of watchers.values()) watcher.close()
  }
}

// A different coordinator may still own a run at startup. Revisit only
// foreign owners and failed reads/claims until they settle or are adopted.
const watchRuns = ({ store, active, recover, label }) => {
  const unresolved = new Set()
  let retry
  let watcher
  let stopped = false
  const schedule = () => {
    if (stopped || retry) return
    retry = setTimeout(() => {
      retry = null
      if (!watcher) start()
      else for (const id of [...unresolved]) visit(id)
    }, 15000)
    retry.unref()
  }
  const visit = id => {
    unresolved.delete(id)
    if (active.has(id)) return
    try {
      const run = store.read(id)
      if (run?.status !== 'running' || !recover(run)) return
    } catch (error) {
      process.stderr.write(`${label} recovery ${id}: ${error.message}\n`)
    }
    unresolved.add(id)
    schedule()
  }
  const start = () => {
    try {
      fs.mkdirSync(store.runDir(), { recursive: true })
      watcher = fs.watch(store.runDir(), { persistent: false }, (_, name) => {
        if (stopped) return
        if (!name) return scan()
        if (/^[a-f0-9-]{36}\.json$/i.test(name)) visit(name.slice(0, -5))
      })
      watcher.on('error', () => {
        watcher.close()
        watcher = null
        schedule()
      })
    } catch (error) {
      process.stderr.write(`${label} watch: ${error.message}\n`)
      schedule()
    }
    scan()
  }
  const scan = () => {
    try {
      for (const id of store.listIds()) visit(id)
    } catch (error) {
      process.stderr.write(`${label} recovery: ${error.message}\n`)
      watcher?.close()
      watcher = null
      schedule()
    }
  }
  start()
  return () => {
    stopped = true
    clearTimeout(retry)
    watcher?.close()
    unresolved.clear()
  }
}

// Long-lived mailboxes have a synchronous reader and an explicit stop.
// A failed watch is retried until the platform can deliver changes again.
const watchMailbox = (dir, accepts, check) => {
  let watcher
  let timer
  let scheduled
  let stopped = false
  const wake = () => {
    if (stopped || scheduled) return
    scheduled = setImmediate(() => {
      scheduled = null
      if (!stopped) check()
    })
  }
  const listen = (initial = false) => {
    if (stopped) return
    try {
      watcher = fs.watch(dir, (_, name) => {
        if (!name || accepts(name)) wake()
      })
      watcher.on('error', () => {
        watcher.close()
        watcher = null
        if (!stopped) timer = setTimeout(listen, 500)
        wake()
      })
    } catch {
      timer = setTimeout(listen, 500)
    }
    if (!initial) wake()
  }
  listen(true)
  return () => {
    stopped = true
    clearImmediate(scheduled)
    clearTimeout(timer)
    watcher?.close()
  }
}

module.exports = { waitForChange, watchRuns, watchMailbox }
