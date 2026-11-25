const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const paths = require('./paths')
const chatInteractionStore = require('./chatInteractionStore')
const { readJson, writeJson, ensureDir } = require('./jsonFile')

const genId = () => `steer_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`

// writeJson stages dotfiles before renaming; only settled records count.
const steerFiles = (dir) => {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith('.json') && !name.startsWith('.'))
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
}

// Called by the API: drop a steer message into the mailbox.
const queuedId = (messageId) => `steer_queue_${crypto.createHash('sha256').update(messageId).digest('hex')}`
const queuedReceipt = (sessionId, messageId, writeDir) => {
  const dir = paths.steerDir(sessionId, writeDir)
  const id = queuedId(messageId)
  return readJson(path.join(dir, `${id}.json`)) || readJson(path.join(dir, `.${id}.claimed.json`))
}

const write = (sessionId, text, writeDir, { queuedMessageId, promptProvenance, images } = {}) => {
  const existing = queuedMessageId && queuedReceipt(sessionId, queuedMessageId, writeDir)
  if (existing) return existing
  const record = { id: queuedMessageId ? queuedId(queuedMessageId) : genId(), text: String(text), createdAt: Date.now(),
    ...(images?.length ? { images } : {}),
    ...(promptProvenance ? { promptProvenance: require('../prompt/provenance').supplied(text, promptProvenance) } : {}),
    ...(queuedMessageId ? { queuedMessageId } : {}) }
  writeJson(path.join(paths.steerDir(sessionId, writeDir), `${record.id}.json`), record)
  if (!queuedMessageId && chatInteractionStore.isUserMessage(record)) chatInteractionStore.recordUser(sessionId, record.createdAt, writeDir)
  return record
}

// Called by the daemon: claim every pending steer, oldest first.
const takePending = (sessionId, writeDir) => {
  const dir = paths.steerDir(sessionId, writeDir)
  const steers = []
  for (const name of steerFiles(dir)) {
    const file = path.join(dir, name)
    let record
    try {
      record = readJson(file, null)
    } catch {
      record = null
    }
    // Keep a receipt when consuming queued input so queue reconciliation cannot
    // resend it if the API process exits before removing the queued row.
    if (record?.queuedMessageId) fs.renameSync(file, path.join(dir, `.${record.id}.claimed.json`))
    else fs.rmSync(file, { force: true })
    if (record && typeof record.text === 'string') steers.push(record)
  }
  steers.sort((a, b) => a.createdAt - b.createdAt)
  return steers
}

// Fires onSteer whenever pending steers exist; returns stop(). fs.watch with a
// polling fallback.
const watch = (sessionId, writeDir, onSteer) => {
  const dir = paths.steerDir(sessionId, writeDir)
  ensureDir(dir)

  let stopped = false
  let watcher = null

  const check = () => {
    if (stopped) return
    if (steerFiles(dir).length > 0) onSteer()
  }

  try {
    watcher = fs.watch(dir, () => check())
  } catch {
    // fs.watch unsupported on this platform; polling covers it.
  }
  const timer = setInterval(check, 500)
  check()

  const stop = () => {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    if (watcher) {
      try {
        watcher.close()
      } catch {
        // ignore
      }
      watcher = null
    }
  }

  return stop
}

const hasPending = (sessionId, writeDir) => steerFiles(paths.steerDir(sessionId, writeDir)).length > 0

module.exports = { write, takePending, watch, queuedReceipt, hasPending }
