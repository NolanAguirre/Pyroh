const fs = require('node:fs')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const config = require('../config')

const directory = writeDir => path.join(writeDir, 'agent-events')
const report = error => process.stderr.write(`agent events: ${error.message}\n`)
const signal = /^(idle|finish|work)\.([a-zA-Z0-9_-]+)(?:\.([a-zA-Z0-9_-]+))?$/

// Daemons and maintenance have separate event loops. Leave a wake-up in
// shared storage, coalescing repeats until maintenance takes it. Run and
// session records remain authoritative even after a missed notification.
const notify = (type, sessionId, runId, writeDir = config.writeDir) => {
  try {
    const name = runId ? `${type}.${sessionId}.${runId}` : `${type}.${sessionId}`
    if (!signal.test(name)) return false
    fs.closeSync(fs.openSync(path.join(directory(writeDir), name), 'w', 0o600))
    return true
  } catch (error) {
    if (error.code !== 'ENOENT') report(error)
    return false
  }
}
const notifyIdle = (sessionId, writeDir) => notify('idle', sessionId, null, writeDir)
const notifyFinish = (sessionId, runId, writeDir) => notify('finish', sessionId, runId, writeDir)

const notifyWork = (name, writeDir, sessionId) => notify('work', name, sessionId, writeDir)

const createAgentEvents = writeDir => {
  const events = new EventEmitter({ captureRejections: true })
  events.on('error', report)
  const subscribe = (type, callback, sessionId) => {
    const listener = async event => {
      if (!sessionId || event.sessionId === sessionId) return callback(event)
    }
    events.on(type, listener)
    return () => events.off(type, listener)
  }
  const dir = directory(writeDir)
  let watcher
  let scheduled
  let retry
  let stopped = false
  const restore = error => {
    report(error)
    if (stopped || retry) return
    retry = setTimeout(() => {
      retry = null
      start()
    }, 1000)
    retry.unref()
  }
  const drain = () => {
    scheduled = null
    if (stopped) return
    try {
      for (const name of fs.readdirSync(dir)) {
        const match = signal.exec(name)
        if (!match) continue
        const [, type, sessionId, runId] = match
        try { fs.unlinkSync(path.join(dir, name)) }
        catch (error) {
          if (error.code !== 'ENOENT') report(error)
          continue
        }
        if (type === 'work') events.emit(type, { name: sessionId, sessionId: runId })
        else events.emit(type, { sessionId, runId })
      }
    } catch (error) { restore(error) }
  }
  const start = () => {
    stopped = false
    if (watcher) return drain()
    try {
      fs.mkdirSync(dir, { recursive: true })
      watcher = fs.watch(dir, () => {
        scheduled ||= setImmediate(drain)
      })
      const current = watcher
      current.on('error', error => {
        if (watcher !== current) return
        current.close()
        watcher = null
        restore(error)
      })
    } catch (error) { restore(error) }
    drain()
  }
  const stop = () => {
    stopped = true
    clearTimeout(retry)
    retry = null
    watcher?.close()
    watcher = null
    clearImmediate(scheduled)
    scheduled = null
    events.removeAllListeners('idle')
    events.removeAllListeners('finish')
    events.removeAllListeners('work')
  }
  return {
    start, stop,
    onWork: callback => subscribe('work', callback),
    onIdle: (callback, sessionId) => subscribe('idle', callback, sessionId),
    onFinish: (callback, sessionId) => subscribe('finish', callback, sessionId),
    finish: event => Promise.all(events.listeners('finish').map(listener => listener(event))),
  }
}

module.exports = { createAgentEvents, notifyIdle, notifyFinish, notifyWork }
