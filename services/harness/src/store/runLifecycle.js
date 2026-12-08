const fs = require('fs')
const path = require('path')
const { randomUUID } = require('crypto')
const config = require('../config')
const { readJson, writeJson, ensureDir } = require('./jsonFile')
const { loadSession } = require('./sessionRecord')
const locks = require('./sessionLock')
const fileLock = require('./fileLock')
const { natsConfig } = require('../harness/natsConfig')
const { createLifecyclePublisher } = require('../harness/lifecyclePublisher')
const { nativeEntry, recoverNativeOutbox, withNativeRecordLock } = require('../distributed/storage/native')

const pumps = new Map()
const typeOf = (run) => {
  if (!run) return null
  if (run.status === 'running' && !run.endedAt) return 'started'
  if (run.status === 'completed') return 'completed'
  if (run.status === 'cancelled') return 'cancelled'
  if (['error', 'disconnected', 'interrupted', 'failed'].includes(run.status)) return 'failed'
  return null
}
const report = (error) => process.stderr.write(`run lifecycle: ${error.message || error}\n`)
const queueDir = (writeDir, storageKey) => path.join(writeDir, 'run-lifecycle', storageKey)

// Prepare the outbox before the atomic run write. Only IDs committed in that
// record can be published, so a crash cannot publish an uncommitted transition.
const writeRun = (file, record, writeDir = config.writeDir) => withNativeRecordLock(file, () => {
  const previous = readJson(file)
  recoverNativeOutbox({ file, record: previous, writeDir, kind: 'run' })
  const sameRun = previous?.id === record.id
  const events = sameRun ? previous.lifecycleEvents || [] : []
  const type = typeOf(record)
  const changed = type && (!sameRun || type !== typeOf(previous))
  let automationEvent
  const next = { ...record, ...(events.length ? { lifecycleEvents: events } : {}) }
  if (changed) {
    const session = loadSession(record.sessionId, writeDir)
    const transport = natsConfig({ writeDir, dbPath: config.dbPath })
    const at = type === 'started' ? (sameRun ? Date.now() : record.startedAt) : record.endedAt || Date.now()
    const eventId = randomUUID()
    const sequence = events.length + 1
    const event = {
      version: 1, eventId, sequence, type, at, storageKey: transport.storageKey,
      sessionId: record.sessionId, runId: record.id,
      parentSessionId: record.parentSessionId || session?.parentSessionId || null,
      parentRunId: record.parentRunId || session?.parentRunId || null,
      rootSessionId: record.rootSessionId || session?.rootSessionId || record.sessionId,
      workspaceId: session?.workspaceId || null,
      childKind: session?.childKind || null, depth: session?.depth ?? 0,
      lineage: session?.lineage || [], scope: record.step ? 'step' : 'run',
      provider: session?.provider || null, model: session?.model || null,
      mode: record.mode, step: record.step || null, phase: record.phase ?? null,
      status: record.status, startedAt: record.startedAt, endedAt: record.endedAt || null,
      durationMs: record.durationMs || 0, error: record.error || null,
      localCommand: record.localCommand || null,
    }
    automationEvent = event
    next.lifecycleEvents = [...events, nativeEntry(event)]
    writeJson(path.join(queueDir(writeDir, transport.storageKey), `${eventId}.json`), {
      file: path.resolve(file), event, queuedAt: Date.now(),
    })
  }
  writeJson(file, next)
  const automations = require('./promptAutomations')
  automations.bind(next.promptProvenance?.promptAutomationId, next.sessionId, next.id, writeDir)
  if (automationEvent) automations.enqueueEvent(automationEvent, 'run', writeDir)
  if (changed) setImmediate(() => { flush(writeDir).catch(report) })
  return next
})

const publishPending = async (writeDir) => {
  const transport = natsConfig({ writeDir, dbPath: config.dbPath })
  const directory = queueDir(writeDir, transport.storageKey)
  ensureDir(directory)
  let lease
  try { lease = fileLock.acquire(path.join(directory, 'publish.lock'), { nonblock: true }) }
  catch (error) {
    if (error.code === 'LOCK_BUSY') return
    throw error
  }
  const publisher = createLifecyclePublisher({ transport, subject: transport.lifecycleSubject,
    name: 'harness-run-lifecycle-publisher' })
  const published = []
  try {
    const pending = fs.readdirSync(directory).filter(name => name.endsWith('.json'))
      .map(name => ({ name, ...readJson(path.join(directory, name)) }))
      .sort((a, b) => a.queuedAt - b.queuedAt || a.event.sequence - b.event.sequence)
    for (const item of pending) {
      const { event, file } = item
      const run = readJson(file)
      const committedEntry = run?.lifecycleEvents?.find(entry => entry.eventId === event.eventId)
      if (committedEntry?.distributedRoute || committedEntry?.transportAcknowledgedAt) {
        fs.rmSync(path.join(directory, item.name), { force: true })
        continue
      }
      if (!run?.lifecycleEvents?.some(entry => entry.eventId === event.eventId)) {
        // A writer may still be between preparing the event and committing it.
        // Leave uncommitted records for a later pass while its lock is held.
        if (locks.holds(event.sessionId, writeDir)) continue
        let sessionLease
        try { sessionLease = locks.acquire(event.sessionId, writeDir, { exclusive: true }) }
        catch (error) {
          if (error.status === 409) continue
          if (loadSession(event.sessionId, writeDir)) throw error
        }
        try {
          if (readJson(file)?.lifecycleEvents?.some(entry => entry.eventId === event.eventId)) continue
          fs.rmSync(path.join(directory, item.name), { force: true })
        } finally { sessionLease?.release() }
        continue
      }
      let sessionLease
      if (event.type !== 'started' && event.scope !== 'step') {
        if (locks.holds(event.sessionId, writeDir)) continue
        try { sessionLease = locks.acquire(event.sessionId, writeDir, { exclusive: true }) }
        catch (error) {
          if (error.status === 409) continue
          throw error
        }
      }
      let payload
      try {
        const session = loadSession(event.sessionId, writeDir)
        payload = { ...event, sessionStatus: session?.status || null,
          sessionUpdatedAt: session?.updatedAt || null, publishedAt: Date.now() }
      } finally { sessionLease?.release() }
      require('./promptAutomations').enqueueEvent(event, 'run', writeDir)
      // Once delivery may have begun, retain the native route even if its ACK
      // is lost. Import must never turn an uncertain native send into a second
      // distributed dispatch path.
      withNativeRecordLock(file, () => {
        const record = readJson(file)
        const entry = record?.lifecycleEvents?.find(entry => entry.eventId === event.eventId)
        if (entry && !entry.nativeDeliveryStartedAt) {
          entry.nativeDeliveryStartedAt = Date.now()
          writeJson(file, record)
        }
      })
      await publisher.publish(payload)
      published.push(item)
    }
    await publisher.close()
    for (const item of published) {
      withNativeRecordLock(item.file, () => {
        const record = readJson(item.file)
        const entry = record?.lifecycleEvents?.find(entry => entry.eventId === item.event.eventId)
        if (entry && !entry.transportAcknowledgedAt) {
          entry.transportAcknowledgedAt = Date.now()
          writeJson(item.file, record)
        }
      })
      fs.rmSync(path.join(directory, item.name), { force: true })
    }
  } catch (cause) {
    throw Object.assign(new Error(`Publish to ${transport.lifecycleSubject} failed: ${cause.message}. Pending events retained for retry.`, { cause }),
      { code: 'RUN_LIFECYCLE_PUBLISH_FAILED' })
  } finally {
    try { publisher.dispose() }
    finally { lease.release() }
  }
}

const flush = (writeDir = config.writeDir) => {
  const active = pumps.get(writeDir)
  if (active) {
    active.again = true
    return active.promise
  }
  const pump = { again: false, promise: null }
  pumps.set(writeDir, pump)
  pump.promise = (async () => {
    do {
      pump.again = false
      await publishPending(writeDir)
    } while (pump.again)
  })().finally(() => pumps.delete(writeDir))
  return pump.promise
}

module.exports = { writeRun, flush }
