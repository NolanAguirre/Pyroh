const fs = require('fs')
const path = require('path')
const { randomUUID } = require('crypto')
const config = require('../config')
const paths = require('./paths')
const fileLock = require('./fileLock')
const { readJson, writeJson, ensureDir } = require('./jsonFile')
const { loadSession } = require('./sessionRecord')
const { natsConfig, retryDelay } = require('../harness/natsConfig')
const { createLifecyclePublisher } = require('../harness/lifecyclePublisher')
const { nativeEntry, recoverNativeOutbox } = require('../distributed/storage/native')

const { recoverNativeEvents } = require('../harness/lifecycleConsumer')

const recovered = new Set()
const retryStates = new Map()
const pumps = new Map()
const retries = new Map()
const report = error => process.stderr.write(`question lifecycle: ${error.message || error}\n`)
const queueDir = (writeDir, storageKey) => path.join(writeDir, 'question-lifecycle', storageKey)

// Question writers cannot take the session lock held by a waiting daemon.
const withQuestionLock = (sessionId, questionId, writeDir, change, options) => {
  ensureDir(paths.questionsDir(sessionId, writeDir))
  const lease = fileLock.acquire(`${paths.questionFile(sessionId, questionId, writeDir)}.lock`, options)
  try {
    const file = paths.questionFile(sessionId, questionId, writeDir)
    let record = readJson(file)
    const prepared = readJson(`${file}.lifecycle-intent`)
    if (prepared) {
      const saved = record?.status === 'pending' && prepared.event.type === 'answered' && readJson(paths.answerFile(sessionId, questionId, writeDir))
      if (saved?.id === questionId && saved.answeredAt === prepared.event.at) {
        record = writeJson(file, { ...record, status: 'answered', answer: saved.answer, answeredAt: saved.answeredAt,
          lifecycleEvents: [...(record.lifecycleEvents || []), nativeEntry(prepared.event)] })
      }
      fs.rmSync(`${file}.lifecycle-intent`, { force: true })
    }
    recoverNativeOutbox({ file, record, writeDir, kind: 'question' })
    return change()
  }
  finally { lease.release() }
}

// Call under the question lock. Prepare before committing, as for run events.
// Only metadata travels through NATS, including for secret answers/approvals.
const writeRecord = (sessionId, record, writeDir = config.writeDir, beforeCommit = () => {}) => {
  const file = paths.questionFile(sessionId, record.id, writeDir)
  const previous = readJson(file)
  const events = previous?.lifecycleEvents || []
  const type = record.status === 'pending' ? 'requested' : record.status
  if (previous?.status === record.status) return writeJson(file, { ...record, lifecycleEvents: events })
  const transport = natsConfig({ writeDir, dbPath: config.dbPath })
  const session = loadSession(sessionId, writeDir)
  const eventId = randomUUID()
  const sequence = events.length + 1
  const at = record.answeredAt || record.cancelledAt || record.expiredAt || record.createdAt
  const event = {
    version: 1, eventId, sequence, type, at, storageKey: transport.storageKey,
    sessionId, questionId: record.id, runId: record.runId || null,
    kind: record.kind, parentSessionId: session?.parentSessionId || null,
    parentRunId: session?.parentRunId || null,
  }
  const next = { ...record, lifecycleEvents: [...events, nativeEntry(event)] }
  writeJson(path.join(queueDir(writeDir, transport.storageKey), `${eventId}.json`), {
    event, queuedAt: Date.now(),
  })
  writeJson(`${file}.lifecycle-intent`, { event })
  beforeCommit()
  writeJson(file, next)
  fs.rmSync(`${file}.lifecycle-intent`, { force: true })
  require('./promptAutomations').enqueueEvent(event, 'question', writeDir)
  require('../harness/agentEvents').notifyWork('questions', writeDir)
  setImmediate(() => { flush(writeDir).catch(report) })
  return next
}

const publishPending = async (writeDir, storageKey) => {
  const transport = natsConfig({ writeDir, dbPath: config.dbPath })
  const directory = queueDir(writeDir, storageKey)
  ensureDir(directory)
  let lease
  try { lease = fileLock.acquire(path.join(directory, 'publish.lock'), { nonblock: true }) }
  catch (error) {
    if (error.code === 'LOCK_BUSY') return false
    throw error
  }
  const publisher = createLifecyclePublisher({ transport, subject: transport.questionLifecycleSubject,
    name: 'harness-question-lifecycle-publisher' })
  let complete = true
  const published = []
  try {
    const pending = fs.readdirSync(directory).filter(name => name.endsWith('.json'))
      .map(name => ({ name, ...readJson(path.join(directory, name)) }))
      .sort((a, b) => a.queuedAt - b.queuedAt || a.event.sequence - b.event.sequence)
    for (const { name, event } of pending) {
      let committed
      try {
        committed = withQuestionLock(event.sessionId, event.questionId, writeDir, () => {
          const question = readJson(paths.questionFile(event.sessionId, event.questionId, writeDir))
          const entry = question?.lifecycleEvents?.find(entry => entry.eventId === event.eventId)
          if (entry?.distributedRoute || entry?.transportAcknowledgedAt) {
            fs.rmSync(path.join(directory, name), { force: true })
            return false
          }
          if (question?.lifecycleEvents?.some(entry => entry.eventId === event.eventId)) return true
          const saved = event.type === 'answered' && question?.status === 'pending' &&
            readJson(paths.answerFile(event.sessionId, event.questionId, writeDir))
          // An answer file is a durable receipt if its writer died before
          // committing the question. Finish that exact prepared transition.
          if (saved?.id === event.questionId && saved.answeredAt === event.at) {
            writeJson(paths.questionFile(event.sessionId, event.questionId, writeDir), {
              ...question, status: 'answered', answer: saved.answer, answeredAt: saved.answeredAt,
              lifecycleEvents: [...(question.lifecycleEvents || []), nativeEntry(event)],
            })
            return true
          }
          fs.rmSync(path.join(directory, name), { force: true })
          return false
        }, { nonblock: true })
      } catch (error) {
        if (error.code !== 'LOCK_BUSY') throw error
        complete = false
        continue
      }
      if (!committed) continue
      require('./promptAutomations').enqueueEvent(event, 'question', writeDir)
      withQuestionLock(event.sessionId, event.questionId, writeDir, () => {
        const file = paths.questionFile(event.sessionId, event.questionId, writeDir)
        const record = readJson(file)
        const entry = record?.lifecycleEvents?.find(entry => entry.eventId === event.eventId)
        if (entry && !entry.nativeDeliveryStartedAt) {
          entry.nativeDeliveryStartedAt = Date.now()
          writeJson(file, record)
        }
      })
      const transportReceipt = await publisher.publish(event)
      published.push({ name, event, transportReceipt })
    }
    await publisher.close()
    for (const { name, event, transportReceipt } of published) {
      withQuestionLock(event.sessionId, event.questionId, writeDir, () => {
        const file = paths.questionFile(event.sessionId, event.questionId, writeDir)
        const record = readJson(file)
        const entry = record?.lifecycleEvents?.find(entry => entry.eventId === event.eventId)
        if (entry && !entry.transportAcknowledgedAt) {
          entry.transportAcknowledgedAt = Date.now()
          entry.transportReceipt = transportReceipt
          writeJson(file, record)
        }
      })
      fs.rmSync(path.join(directory, name), { force: true })
    }
    return complete
  } catch (cause) {
    throw Object.assign(new Error(`Publish to ${transport.questionLifecycleSubject} failed: ${cause.message}. Pending events retained for retry.`, { cause }),
      { code: 'QUESTION_LIFECYCLE_PUBLISH_FAILED' })
  } finally {
    try { publisher.dispose() }
    finally { lease.release() }
  }
}

const retry = writeDir => {
  if (retries.has(writeDir)) return
  const timer = setTimeout(() => {
    retries.delete(writeDir)
    flush(writeDir).catch(report)
  }, Math.max(1000, (retryStates.get(writeDir)?.nextAt || 0) - Date.now()))
  timer.unref()
  retries.set(writeDir, timer)
}

const flush = (writeDir = config.writeDir) => {
  const active = pumps.get(writeDir)
  if (active) {
    active.again = true
    return active.promise
  }
  if (retryStates.get(writeDir)?.nextAt > Date.now()) return Promise.resolve()
  clearTimeout(retries.get(writeDir))
  retries.delete(writeDir)
  const pump = { again: false, promise: null }
  pumps.set(writeDir, pump)
  pump.promise = (async () => {
    do {
      pump.again = false
      if (!recovered.has(writeDir)) {
        const transport = natsConfig({ writeDir })
        await recoverNativeEvents({ transport, kind: 'question', admit: (event, { file, record }) => {
          recoverNativeOutbox({ file, record, writeDir, kind: 'question' })
        } })
        recovered.add(writeDir)
      }
      const transport = natsConfig({ writeDir })
      const root = path.join(writeDir, 'question-lifecycle')
      ensureDir(root)
      const keys = new Set([transport.storageKey, ...fs.readdirSync(root, { withFileTypes: true })
        .filter(item => item.isDirectory() && /^[a-f0-9-]+$/.test(item.name)).map(item => item.name)])
      for (const key of keys) {
        if (!await publishPending(writeDir, key)) retry(writeDir)
      }
    } while (pump.again)
  })().then(() => retryStates.delete(writeDir)).catch(error => {
    const attempts = (retryStates.get(writeDir)?.attempts || 0) + 1
    retryStates.set(writeDir, { attempts, nextAt: Date.now() + retryDelay(attempts - 1) })
    retry(writeDir)
    throw error
  }).finally(() => pumps.delete(writeDir))
  return pump.promise
}

module.exports = { withQuestionLock, writeRecord, flush }
