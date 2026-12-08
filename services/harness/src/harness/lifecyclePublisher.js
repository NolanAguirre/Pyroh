const { connect, JSONCodec } = require('nats')
const { DEFAULTS, validateContract } = require('../distributed/contracts')
const { ensureStream, retryDelay, transportError } = require('./natsConfig')

const createLifecyclePublisher = ({ transport, subject, name }) => {
  const timeout = Math.min(transport.timeout, 5000)
  const codec = JSONCodec()
  let connection = null
  let opening = null
  let stopped = false
  let state = { state: 'idle', error: null, retryAt: null }
  let failures = 0
  let streamCreated = null

  const dispose = () => {
    stopped = true
    connection?.close().catch(() => {})
  }
  const open = async () => {
    if (connection && !connection.isClosed()) return connection
    if (!opening) opening = (async () => {
      const active = await connect({ servers: transport.servers, name, timeout, reconnect: false })
      try {
        if (stopped) throw transportError('transport_closed', 'Lifecycle publisher is closed')
        const { info } = await ensureStream(active, transport)
        streamCreated = info.created
        connection = active
        return active
      } catch (error) {
        await active.close()
        throw error
      }
    })().finally(() => { opening = null })
    return opening
  }
  // Call only for committed outbox/native records. A successful return proves
  // broker persistence, never owner acceptance or application completion.
  const publish = async (payload, options = {}) => {
    if (stopped) throw transportError('transport_closed', 'Lifecycle publisher is closed')
    if (state.retryAt > Date.now()) throw transportError(state.error.code, state.error.message)
    const destination = options.subject || subject
    if (!destination?.startsWith(`${transport.prefix}.`) || /[*>\s]/.test(destination)) {
      throw transportError('transport_config', 'Publish subject is outside the local lifecycle stream')
    }
    const id = options.id || payload.eventId || payload.requestId || payload.id
    if (typeof id !== 'string' || !id) throw transportError('invalid_contract', 'Stable message ID required')
    const bytes = codec.encode(payload)
    if (bytes.length > DEFAULTS.maxEnvelopeBytes) throw transportError('invalid_contract', 'Lifecycle envelope exceeds 256 KiB')
    try {
      const active = await open()
      const ack = await active.jetstream({ timeout }).publish(destination, bytes, {
        msgID: `${destination}:${id}`, timeout, expect: { streamName: transport.stream },
      })
      if (ack.stream !== transport.stream || !Number.isSafeInteger(ack.seq) || ack.seq < 1) {
        throw transportError('transport_ack', 'Invalid JetStream publish acknowledgement')
      }
      failures = 0
      state = { state: 'ready', error: null, retryAt: null }
      return { transport: 'local_jetstream', stream: ack.stream, sequence: ack.seq,
        duplicate: ack.duplicate, streamCreated, peerId: transport.peerId, acknowledgedAt: Date.now() }
    } catch (cause) {
      const capacity = /space|storage|limit|maximum|resources/i.test(cause.message) || ['ENOSPC', 'EDQUOT', 'storage_full'].includes(cause.code)
      const error = transportError(capacity ? 'transport_full' : 'broker_unavailable', `${cause.message}. Committed outbox retained`)
      state = { state: capacity ? 'backpressure' : 'unavailable', error: { code: error.code, message: error.message }, retryAt: Date.now() + retryDelay(failures++) }
      const active = connection
      connection = null
      await active?.close()
      throw error
    }
  }
  const generation = async () => {
    if (state.retryAt > Date.now()) throw transportError(state.error.code, state.error.message)
    const active = await open()
    const { info } = await ensureStream(active, transport)
    streamCreated = info.created
    return streamCreated
  }
  const close = async () => {
    dispose()
    await opening?.catch(() => {})
    await connection?.close()
  }
  return { publish, generation, close, dispose, status: () => ({ ...state }) }
}

// The local broker is an independent durable delivery cache. Peer delivery and
// application receipts remain separate, direct authorized protocols.
const createLifecycleOutboxPublisher = ({ transport, storage, name = 'harness-distributed-outbox' }) => {
  const publisher = createLifecyclePublisher({ transport, name })
  let active = null
  let retryAt = 0
  let attempts = 0
  let lastError = null
  const flush = () => {
    if (active) return active
    if (retryAt > Date.now()) return Promise.resolve()
    active = (async () => {
      const streamCreated = await publisher.generation()
      let after = 0
      do {
        const page = storage.listOutbox({ after, limit: 100 })
        for (const item of page.items) {
          validateContract(item.envelope.kind, item.envelope)
          for (const recipient of item.recipients) {
            if (item.applicationReceipts[recipient]) continue
            const receipt = item.transportReceipts[recipient]?.receipt
            // Unlimited age retention and deny-delete/purge make this generation
            // a durable cache. A replaced stream is rebuilt from the journal.
            if (receipt?.transport === 'local_jetstream' && receipt.streamCreated === streamCreated && receipt.stream === transport.stream) continue
            const ack = await publisher.publish(item.envelope, {
              subject: transport.route(item.envelope, recipient), id: item.id,
            })
            storage.acknowledgeTransport({ id: item.id, peerId: recipient, receipt: ack })
          }
        }
        after = page.next
      } while (after !== null)
      attempts = 0
      retryAt = 0
      lastError = null
    })().catch(error => {
      retryAt = Date.now() + retryDelay(attempts++)
      lastError = { code: error.code || 'broker_unavailable', message: error.message }
      throw error
    }).finally(() => { active = null })
    return active
  }
  const stop = async () => {
    publisher.dispose()
    await active?.catch(() => {})
    await publisher.close()
  }
  return { flush, stop, status: () => lastError ? { state: 'unavailable', error: lastError, retryAt } : publisher.status() }
}

module.exports = { createLifecyclePublisher, createLifecycleOutboxPublisher }
