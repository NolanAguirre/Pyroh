const fs = require('fs')
const path = require('path')
const { randomUUID } = require('crypto')
const config = require('../config')
const { readJson, writeJson, ensureDir } = require('./jsonFile')
const { loadSession } = require('./sessionRecord')
const { writeLineage } = require('./groups/relationships')
const { started } = require('./groups/turns')
const locks = require('./sessionLock')
const fileLock = require('./fileLock')
const { natsConfig, retryDelay } = require('../harness/natsConfig')
const { createLifecyclePublisher } = require('../harness/lifecyclePublisher')
const { nativeEntry, recoverNativeOutbox, withNativeRecordLock } = require('../distributed/storage/native')

const { recoverNativeEvents } = require('../harness/lifecycleConsumer')

const recovered = new Set()
const retryStates = new Map()
const pumps = new Map()
const retries = new Map()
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
  writeLineage(file, previous, next, writeDir)
  if ((!sameRun && next.delegationDelivery) || (started(next) && !started(previous))) {
    // Membership is derived from the committed turn. It must never prevent a
    // standalone daemon from starting or delivering a child result.
    try { require('./groups/modeReferences').recordTurn(next, writeDir) }
    catch (error) { report(error) }
  }
  const automations = require('./promptAutomations')
  automations.bind(next.promptProvenance?.promptAutomationId, next.sessionId, next.id, writeDir)
  if (automationEvent) automations.enqueueEvent(automationEvent, 'run', writeDir)
  if (changed) require('../harness/agentEvents').notifyWork('runs', writeDir)
  if (changed) setImmediate(() => { flush(writeDir).catch(report) })
  return next
})

const publishPending = async (writeDir, storageKey) => {
  const transport = natsConfig({ writeDir, dbPath: config.dbPath })
  const directory = queueDir(writeDir, storageKey)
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
      sessionLease?.release()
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
      const transportReceipt = await publisher.publish(event)
      published.push({ ...item, transportReceipt })
    }
    await publisher.close()
    for (const item of published) {
      withNativeRecordLock(item.file, () => {
        const record = readJson(item.file)
        const entry = record?.lifecycleEvents?.find(entry => entry.eventId === item.event.eventId)
        if (entry && !entry.transportAcknowledgedAt) {
          entry.transportAcknowledgedAt = Date.now()
          entry.transportReceipt = item.transportReceipt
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
        await recoverNativeEvents({ transport, kind: 'run', admit: (event, { file, record }) => {
          recoverNativeOutbox({ file, record, writeDir, kind: 'run' })
        } })
        recovered.add(writeDir)
      }
      const transport = natsConfig({ writeDir })
      const root = path.join(writeDir, 'run-lifecycle')
      ensureDir(root)
      const keys = new Set([transport.storageKey, ...fs.readdirSync(root, { withFileTypes: true })
        .filter(item => item.isDirectory() && /^[a-f0-9-]+$/.test(item.name)).map(item => item.name)])
      for (const key of keys) {
        await publishPending(writeDir, key)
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

module.exports = { writeRun, flush }
