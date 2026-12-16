const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { connect, JSONCodec, AckPolicy, DeliverPolicy, ReplayPolicy, nanos } = require('nats')
const { DEFAULTS, contentDigest, validateContract } = require('../distributed/contracts')
const { readJson, readJsonAsync, writeJson } = require('../store/jsonFile')
const { syncDirectorySync } = require('../store/storageFs')
const fileLock = require('../store/fileLock')
const paths = require('../store/paths')
const { ensureStream, retryDelay, consumerName, transportError } = require('./natsConfig')

const transient = error => ['ENOSPC', 'EDQUOT', 'EIO', 'EROFS', 'LOCK_BUSY', 'LOCK_TIMEOUT', 'storage_full',
  'transport_full', 'broker_unavailable', 'sequence_gap', 'execution_uncertain',
  'owner_busy', 'parent_busy', 'content_pending'].includes(error.code)
const nativePayload = payload => {
  const { publishedAt, sessionStatus, sessionUpdatedAt, ...event } = payload
  return event
}

// This ledger is delivery metadata, not application state. Native receipts and
// card 03's journals remain authoritative. Never evict pending/quarantined work.
const createInbox = (transport, durable) => {
  const directory = path.join(transport.writeDir, 'distributed', 'transport', transport.peerId)
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const file = path.join(directory, `${durable}.json`)
  const transaction = (change, admission = false) => {
    const lease = fileLock.acquire(`${file}.lock`, { timeout: 5000 })
    try {
      const state = readJson(file) || { version: 1, durable, items: {}, quarantine: {} }
      if (state.version !== 1 || state.durable !== durable) throw transportError('id_conflict', 'Inbox identity changed')
      const before = JSON.stringify(state)
      const result = change(state)
      if (JSON.stringify(state) !== before) {
        const capacity = fileLock.acquire(path.join(directory, 'capacity.lock'), { timeout: 5000 })
        try {
          const otherBytes = fs.readdirSync(directory).filter(name => name.endsWith('.json') && name !== path.basename(file))
            .reduce((total, name) => total + fs.statSync(path.join(directory, name)).size, 0)
          // Reserve a quarter for completing already admitted work and recording
          // failures. The limit covers all consumers for this installation.
          const maximum = admission ? Math.floor(transport.inboxBytes * 0.75) : transport.inboxBytes
          if (otherBytes + Buffer.byteLength(JSON.stringify(state, null, 2)) + 1 > maximum) {
            throw transportError('storage_full', 'Lifecycle inbox capacity exhausted; accepted work retained')
          }
          writeJson(file, state)
          for (const dir of [directory, path.dirname(directory), path.dirname(path.dirname(directory))]) {
            syncDirectorySync(dir)
          }
        } finally { capacity.release() }
      }
      return result
    } finally { lease.release() }
  }
  const admit = (id, event) => transaction(state => {
    const sha256 = contentDigest(event)
    const item = state.items[id]
    if (item && item.sha256 !== sha256) throw transportError('id_conflict', 'Lifecycle message ID changed payload')
    return state.items[id] ||= { id, event, sha256, state: 'pending', attempts: 0, nextAt: 0, receivedAt: Date.now() }
  }, true)
  const quarantine = (bytes, error, subject) => transaction(state => {
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    state.quarantine[sha256] ||= { sha256, subject, bytes: Buffer.from(bytes).toString('base64'),
      error: { code: error.code || 'invalid_contract', message: error.message }, quarantinedAt: Date.now() }
  }, true)
  const existing = (id, event) => transaction(state => {
    const item = state.items[id]
    if (item && item.sha256 !== contentDigest(event)) throw transportError('id_conflict', 'Lifecycle message ID changed payload')
    return item
  })
  const summary = () => transaction(state => ({
    pending: Object.values(state.items).filter(item => item.state === 'pending').length,
    quarantined: Object.keys(state.quarantine).length + Object.values(state.items).filter(item => item.state === 'quarantined').length,
  }))
  const pending = () => transaction(state => Object.values(state.items).filter(item => item.state === 'pending' && item.nextAt <= Date.now()))
  const nextRetry = () => transaction(state => Object.values(state.items)
    .reduce((next, item) => item.state === 'pending' ? Math.min(next, item.nextAt) : next, Infinity))
  const applied = id => transaction(state => {
    const item = state.items[id]
    Object.assign(item, { state: 'applied', appliedAt: Date.now(), error: null })
  })
  const failed = (id, error) => transaction(state => {
    const item = state.items[id]
    if (!transient(error)) item.attempts += 1
    Object.assign(item, { state: item.attempts >= transport.maxDeliveries ? 'quarantined' : 'pending',
      nextAt: Date.now() + retryDelay(item.attempts), error: { code: error.code || 'application_failure', message: error.message } })
    return item.state
  })
  const retryQuarantined = ({ id, sha256 }) => transaction(state => {
    const item = state.items[id]
    if (!item || item.state !== 'quarantined' || item.sha256 !== sha256) {
      throw transportError('id_conflict', 'Explicit quarantined message ID and digest required')
    }
    Object.assign(item, { state: 'pending', attempts: 0, nextAt: 0 })
  })
  const inspect = ({ after = 0, limit = 100 } = {}) => transaction(state => {
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw transportError('invalid_contract', 'Invalid inbox page')
    }
    const entries = [...Object.values(state.items), ...Object.values(state.quarantine)]
    return { items: entries.slice(after, after + limit), next: after + limit < entries.length ? after + limit : null }
  })
  return { admit, existing, summary, quarantine, pending, nextRetry, applied, failed, retryQuarantined, inspect,
    lease: () => fileLock.acquire(path.join(directory, `${durable}.consumer.lock`), { nonblock: true }) }
}

const nativeFile = (transport, kind, event) => {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(event.sessionId) ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(kind === 'question' ? event.questionId : event.runId)) {
    throw transportError('invalid_contract', 'Invalid native lifecycle identity')
  }
  if (kind === 'question') return paths.questionFile(event.sessionId, event.questionId, transport.writeDir)
  if (event.scope !== 'step') return paths.runFile(event.sessionId, event.runId, transport.writeDir)
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(event.step) ||
    event.phase !== null && event.phase !== undefined && !/^[a-zA-Z0-9_-]{1,128}$/.test(String(event.phase))) {
    throw transportError('invalid_contract', 'Invalid native step identity')
  }
  return paths.stepRunFile(event.sessionId, event.phase, event.step, transport.writeDir)
}
const admitNativeEvent = (transport, kind, event) => {
  const record = readJson(nativeFile(transport, kind, event))
  const entry = record?.lifecycleEvents?.find(item => item.eventId === event.eventId)
  if (!entry?.event || entry.distributedRoute || contentDigest(entry.event) !== contentDigest(event)) {
    throw transportError('replay_unavailable', 'Committed native lifecycle payload is unavailable or has another route')
  }
}
const recoverNativeEvents = async ({ transport, kind, admit }) => {
  const sessions = await require('../store/sessionList').listSessionsAsync(transport.writeDir)
  const entries = async directory => {
    try { return await fs.promises.readdir(directory, { withFileTypes: true }) }
    catch (error) { if (error.code === 'ENOENT') return []
      throw error }
  }
  for (const session of sessions) {
    const root = paths.sessionDir(session.id, transport.writeDir)
    const directories = kind === 'question' ? [paths.questionsDir(session.id, transport.writeDir)]
      : [paths.runsDir(session.id, transport.writeDir), root,
        ...(await entries(root)).filter(item => item.isDirectory() && item.name.startsWith('phase-')).map(item => path.join(root, item.name))]
    for (const directory of directories) {
      for (const item of (await entries(directory)).filter(item => item.isFile() && item.name.endsWith('.json'))) {
        const record = await readJsonAsync(path.join(directory, item.name))
        for (const entry of record?.lifecycleEvents || []) {
          // Legacy entries without payloads need card 15's explicit migration.
          if (!entry.event || entry.distributedRoute) continue
          await admit(entry.event, { file: path.join(directory, item.name), record })
          // Admission uses synchronous durable locks. Yield between receipts so
          // replay in the API process cannot starve HTTP requests or heartbeats.
          await new Promise(resolve => setImmediate(resolve))
        }
      }
    }
  }
}

const createLifecycleConsumer = ({ transport, subject, name, valid, onEvent, kind,
  admit: admitApplication, recover, filter = () => true, inactiveThresholdMs, onReconnect = async () => {} }) => {
  if (!kind && (typeof admitApplication !== 'function' || typeof recover !== 'function')) {
    throw transportError('transport_config', 'Durable application admission and recovery hooks are required')
  }
  const codec = JSONCodec()
  const durable = consumerName(transport, subject, name)
  const inbox = createInbox(transport, durable)
  let stopped = false
  let started = false
  let connection = null
  let messages = null
  let statuses = null
  let lease = null
  let timer = null
  let work = null
  let failures = 0
  let recovered = false
  let state = { state: 'idle', error: null }
  const report = error => {
    state = { state: transient(error) && ['storage_full', 'ENOSPC', 'EDQUOT', 'transport_full'].includes(error.code) ? 'backpressure' : 'unavailable',
      error: { code: error.code || 'broker_unavailable', message: error.message || String(error) } }
    if (!stopped) process.stderr.write(`${name}: ${state.error.code}: ${state.error.message}\n`)
  }
  let retry
  // Break the receive loop only when an admitted effect is due for retry.
  // The consumer lease still serializes retries with broker delivery.
  const scheduleRetry = () => {
    clearTimeout(retry)
    if (!messages || stopped) return
    const at = inbox.nextRetry()
    if (!Number.isFinite(at)) return
    const current = messages
    retry = setTimeout(() => current.stop(), Math.max(1, at - Date.now()))
  }
  const apply = async item => {
    if (stopped || item.state !== 'pending' || item.nextAt > Date.now()) return
    try {
      // Callbacks must use durable native receipts/effect reservations. A crash
      // after their commit and before this marker deliberately repeats them.
      await onEvent(item.event)
      inbox.applied(item.id)
    } catch (error) {
      const outcome = inbox.failed(item.id, error)
      scheduleRetry()
      report(error)
      if (outcome === 'quarantined') process.stderr.write(`${name}: quarantined ${item.id}; payload retained\n`)
    }
  }
  const admit = async payload => {
    if (stopped) return
    const event = kind ? nativePayload(payload) : payload
    if (!valid(event)) throw transportError('invalid_contract', 'Invalid lifecycle event')
    if (!filter(event)) return
    const id = kind ? validateContract('uuid', event.eventId) : event.kind
      ? `${event.kind}:${event.issuer.peerId}:${event.id}` : `request:${event.sessionId}:${event.requestId}`
    if (kind) {
      // A durable delivery receipt remains valid when native records are later
      // archived. Changed bytes under the same event ID are still rejected.
      const previous = inbox.existing(id, event)
      if (previous?.state === 'applied' || previous?.state === 'quarantined') return
      admitNativeEvent(transport, kind, event)
    } else await admitApplication(event)
    const item = inbox.admit(id, event)
    await apply(item)
  }
  const recoverApplication = async () => {
    const recoverOne = async event => {
      try { await admit(event) }
      catch (error) {
        if (transient(error)) throw error
        inbox.quarantine(codec.encode(event), error, subject)
        report(error)
      }
    }
    if (kind) await recoverNativeEvents({ transport, kind, admit: recoverOne })
    else await recover(recoverOne)
    await onReconnect()
    recovered = true
  }
  const receive = async message => {
    try {
      if (message.data.length > DEFAULTS.maxEnvelopeBytes) throw transportError('invalid_contract', 'Oversized lifecycle message')
      await admit(codec.decode(message.data))
    } catch (error) {
      if (transient(error)) {
        message.nak(retryDelay(failures))
        throw error
      }
      // No TERM/ACK until the poison bytes and reason are fsynced locally.
      inbox.quarantine(message.data, error, message.subject)
      process.stderr.write(`${name}: quarantined broker message ${message.seq}: ${error.message}\n`)
    }
    if (!await message.ackAck({ timeout: Math.min(transport.timeout, 5000) })) {
      throw transportError('broker_unavailable', 'JetStream consumer acknowledgement was not confirmed')
    }
  }
  const cycle = async () => {
    lease ||= inbox.lease()
    // Recovery and admitted work can progress while the broker is offline.
    if (!recovered) await recoverApplication()
    for (const item of inbox.pending()) await apply(item)
    const active = await connect({ servers: transport.servers, name, timeout: Math.min(transport.timeout, 5000), reconnect: false })
    connection = active
    if (stopped) return
    const { manager } = await ensureStream(active, transport)
    const expected = { durable_name: durable, filter_subject: subject, ack_policy: AckPolicy.Explicit,
      deliver_policy: DeliverPolicy.All, replay_policy: ReplayPolicy.Instant,
      ack_wait: nanos(DEFAULTS.jetStreamAckWaitMs), max_deliver: -1, max_ack_pending: 1,
      // Older NATS servers reject BackOff with unlimited MaxDeliver. Keep
      // unlimited delivery: AckWait covers timeouts and nak(delay) covers errors.
      max_waiting: 1, max_batch: 1, num_replicas: 1, mem_storage: false }
    if (inactiveThresholdMs !== undefined) {
      if (!Number.isSafeInteger(inactiveThresholdMs) || inactiveThresholdMs < DEFAULTS.jetStreamAckWaitMs) {
        throw transportError('transport_config', 'Invalid consumer inactivity interval')
      }
      expected.inactive_threshold = nanos(inactiveThresholdMs)
    }
    let info
    try { info = await manager.consumers.info(transport.stream, durable) }
    catch (error) {
      if (error.api_error?.err_code !== 10014) throw error
      // Rebuild from application receipts/cursors, then replay the retained
      // stream from its beginning. Never reuse broker sequence as app sequence.
      await recoverApplication()
      info = await manager.consumers.add(transport.stream, expected)
    }
    for (const key of Object.keys(expected)) {
      const actual = info.config[key] ?? (typeof expected[key] === 'boolean' ? false : typeof expected[key] === 'number' ? 0 : undefined)
      if (JSON.stringify(actual) !== JSON.stringify(expected[key])) {
        throw transportError('transport_config', `JetStream consumer ${durable} has incompatible ${key}`)
      }
    }
    await onReconnect()
    if (stopped) return
    state = { state: 'ready', error: null }
    const consumer = await active.jetstream().consumers.get(transport.stream, durable)
    messages = await consumer.consume({ max_messages: 1, abort_on_missing_resource: true })
    const current = messages
    statuses = await current.status()
    const monitor = async () => {
      for await (const status of statuses) {
        if (['heartbeats_missed', 'consumer_deleted', 'consumer_not_found', 'stream_not_found', 'no_responders'].includes(status.type)) {
          report(transportError('broker_unavailable', String(status.type)))
          current.stop()
        }
      }
    }
    monitor().catch(error => { report(error)
      current.stop() })
    active.closed().then(error => {
      if (error) report(error)
      current.stop()
    }).catch(report)
    scheduleRetry()
    try {
      for await (const message of current) {
        if (stopped) break
        const heartbeat = setInterval(() => message.working(), DEFAULTS.jetStreamAckWaitMs / 3)
        try {
          await receive(message)
          failures = 0
        } finally { clearInterval(heartbeat) }
      }
    } finally { clearTimeout(retry) }
  }
  const tick = () => {
    if (stopped || work) return
    work = cycle().catch(error => { failures += 1
      report(error) }).finally(async () => {
      statuses?.stop()
      messages?.stop()
      await connection?.close()
      connection = null
      messages = null
      work = null
      if (!stopped) timer = setTimeout(tick, retryDelay(failures))
    })
  }
  const start = () => {
    if (started || stopped) return
    started = true
    tick()
  }
  const stop = async () => {
    stopped = true
    clearTimeout(timer)
    clearTimeout(retry)
    statuses?.stop()
    messages?.stop()
    await connection?.close()
    await work
    lease?.release()
    lease = null
  }
  const retryQuarantined = input => {
    inbox.retryQuarantined(input)
    scheduleRetry()
  }
  return { start, stop, status: () => ({ ...state, durable, ...inbox.summary() }), inspect: inbox.inspect, retryQuarantined }
}

// Authorized remote ingress is explicitly supplied by later peer/runtime
// integration. No trust, owner policy, snapshot verifier or native proof fallback.
const createDistributedLifecycleConsumer = ({ storage, contextFor, authFor, onCommand, ...options }) => {
  if (typeof contextFor !== 'function' || typeof authFor !== 'function') {
    throw transportError('transport_config', 'Explicit authenticated replica and command contexts are required')
  }
  const applyEvent = async event => {
    const context = await contextFor(event)
    let cursor = storage.getReplayState({ cursor: { ownerPeerId: event.owner.peerId,
      sessionId: event.target.sessionId, epoch: event.owner.epoch, sequence: '0' } }).cursor
    while (true) {
      const applied = storage.applyNextEvent({ context, cursor })
      if (!applied) break
      cursor = applied.cursor
    }
    if (BigInt(cursor.sequence) < BigInt(event.sequence)) throw transportError('sequence_gap', 'Application cursor awaits replay')
  }
  return createLifecycleConsumer({ ...options,
    valid: envelope => ['command', 'event'].includes(envelope?.kind) && Boolean(validateContract(envelope.kind, envelope)),
    admit: async envelope => {
      if (envelope.kind === 'event') storage.acceptEvent({ context: await contextFor(envelope), event: envelope })
      else storage.acceptCommand({ ...await authFor(envelope), command: envelope })
    },
    onEvent: async envelope => {
      if (envelope.kind === 'event') await applyEvent(envelope)
      else {
        if (typeof onCommand !== 'function') throw transportError('execution_uncertain', 'Owner command driver is not configured')
        await onCommand(envelope)
      }
    },
    recover: async admit => {
      let after = 0
      do {
        const page = storage.listInbox({ after, limit: 100 })
        for (const item of page.items) {
          if (item.appliedAt === null) await admit(item.event)
        }
        after = page.next
      } while (after !== null)
      after = 0
      do {
        const page = storage.listCommands({ after, limit: 100 })
        for (const item of page.items) {
          if (item.direction === 'inbound' && !['applied', 'rejected', 'expired', 'cancelled'].includes(item.receipt.outcome)) await admit(item.command)
        }
        after = page.next
      } while (after !== null)
    },
  })
}

module.exports = { createLifecycleConsumer, createDistributedLifecycleConsumer, recoverNativeEvents }
