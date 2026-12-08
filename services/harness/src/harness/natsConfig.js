const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { nanos, StorageType, RetentionPolicy, DiscardPolicy } = require('nats')
const { createIdentityService } = require('../distributed/identity')
const { DEFAULTS, validateContract } = require('../distributed/contracts')

const HARNESS_NATS_URL = process.env.HARNESS_NATS_URL
const HARNESS_SPAWN_TIMEOUT_MS = process.env.HARNESS_SPAWN_TIMEOUT_MS
const HARNESS_NATS_MAX_BYTES = process.env.HARNESS_NATS_MAX_BYTES
const HARNESS_NATS_MAX_MESSAGES = process.env.HARNESS_NATS_MAX_MESSAGES
const HARNESS_NATS_INBOX_BYTES = process.env.HARNESS_NATS_INBOX_BYTES
const ENV_USER = process.env.ENV_USER
const USER = process.env.USER

const transportError = (code, message) => Object.assign(new Error(message), { code, status: 503 })
const integer = (value, fallback, name, minimum = 1, maximum = Number.MAX_SAFE_INTEGER) => {
  const result = Number(value || fallback)
  if (!Number.isSafeInteger(result) || result < minimum || result > maximum) {
    throw transportError('transport_config', `Invalid ${name}: expected ${minimum}..${maximum}`)
  }
  return result
}
const readNatsSetting = name => {
  const root = path.resolve(__dirname, '../../../nats/env-dir')
  const user = ENV_USER || USER || 'default'
  for (const directory of user === 'default' ? ['default'] : [user, 'default']) {
    try { return fs.readFileSync(path.join(root, directory, name), 'utf8').trim() }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  throw new Error(`Missing NATS ${name} in ${root}`)
}
const retryDelay = attempt => Math.min(DEFAULTS.retryMaxMs, DEFAULTS.retryMinMs * 2 ** Math.min(attempt, 16))
const consumerName = (transport, subject, name) => `c_${createHash('sha256').update(`${transport.peerId}\n${subject}\n${name}`).digest('hex').slice(0, 40)}`

const natsConfig = ({ writeDir, anchorDir }) => {
  const servers = HARNESS_NATS_URL || `nats://${readNatsSetting('HOST')}:${readNatsSetting('PORT')}`
  const timeout = integer(HARNESS_SPAWN_TIMEOUT_MS, 30000, 'HARNESS_SPAWN_TIMEOUT_MS', 1000, 300000)
  const { peerId } = createIdentityService({ writeDir, anchorDir }).installation()
  const prefix = `harness.lifecycle.v1.${peerId}`
  const route = (envelope, recipient) => {
    validateContract(envelope.kind, envelope)
    validateContract('uuid', recipient)
    return `${prefix}.outbox.${recipient}.${envelope.target.workspaceId}.${envelope.kind}`
  }
  return { servers, timeout, writeDir, peerId, storageKey: peerId, prefix, route,
    stream: `HARNESS_LIFECYCLE_${peerId.replaceAll('-', '_')}_V1`,
    subject: `harness.agent-spawn.${peerId}.v1`,
    promptSubject: `harness.agent-prompt.${peerId}.v1`,
    spawnSubject: `${prefix}.native.spawn`,
    lifecycleSubject: `${prefix}.native.run`,
    questionLifecycleSubject: `${prefix}.native.question`,
    maxBytes: integer(HARNESS_NATS_MAX_BYTES, 536870912, 'HARNESS_NATS_MAX_BYTES', DEFAULTS.maxEnvelopeBytes),
    maxMessages: integer(HARNESS_NATS_MAX_MESSAGES, 100000, 'HARNESS_NATS_MAX_MESSAGES'),
    inboxBytes: integer(HARNESS_NATS_INBOX_BYTES, 67108864, 'HARNESS_NATS_INBOX_BYTES', DEFAULTS.maxEnvelopeBytes),
    maxDeliveries: 5,
  }
}
const streamConfig = transport => ({
  name: transport.stream, subjects: [`${transport.prefix}.>`], storage: StorageType.File,
  retention: RetentionPolicy.Limits, discard: DiscardPolicy.New, num_replicas: 1,
  max_bytes: transport.maxBytes, max_msgs: transport.maxMessages, max_msg_size: DEFAULTS.maxEnvelopeBytes,
  // No automatic eviction of unacknowledged work, even after the replay horizon.
  max_age: 0, max_consumers: 10000, max_msgs_per_subject: -1,
  duplicate_window: nanos(DEFAULTS.jetStreamDuplicateWindowMs), allow_rollup_hdrs: false,
  deny_delete: true, deny_purge: true,
})
const ensureStream = async (connection, transport) => {
  const manager = await connection.jetstreamManager({ timeout: Math.min(transport.timeout, 5000) })
  const expected = streamConfig(transport)
  let info
  try { info = await manager.streams.info(transport.stream) }
  catch (error) {
    if (error.api_error?.err_code !== 10059) throw error
    try { info = await manager.streams.add(expected) }
    catch (cause) {
      // Another local publisher may have created the identical stream.
      if (cause.api_error?.err_code !== 10058) throw cause
      info = await manager.streams.info(transport.stream)
    }
  }
  for (const key of Object.keys(expected).filter(key => key !== 'subjects')) {
    const actual = info.config[key] ?? (typeof expected[key] === 'boolean' ? false : typeof expected[key] === 'number' ? 0 : undefined)
    if (actual !== expected[key]) {
      throw transportError('transport_config', `JetStream ${transport.stream} has incompatible ${key}; explicit reconciliation required`)
    }
  }
  if (info.config.subjects?.length !== 1 || info.config.subjects[0] !== expected.subjects[0]) {
    throw transportError('transport_config', `JetStream ${transport.stream} has incompatible subjects`)
  }
  return { manager, info }
}

module.exports = { natsConfig, ensureStream, streamConfig, retryDelay, consumerName, transportError }
