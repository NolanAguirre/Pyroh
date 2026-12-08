const fs = require('node:fs')
const { connect, JSONCodec } = require('nats')
const transport = require('./spawnConfig')
const config = require('../config')
const paths = require('../store/paths')
const { readJson } = require('../store/jsonFile')
const { readReceipt, withRecord } = require('./spawnRecord')
const { createLifecyclePublisher } = require('./lifecyclePublisher')
const { createLifecycleConsumer } = require('./lifecycleConsumer')
const { retryDelay, transportError } = require('./natsConfig')
const { validateRequest, validateReply, serializeError, VERSION } = require('./spawnProtocol')

// A notification may be retried, but only the original durable native receipt
// authorizes dispatch. Expired callers and uncertain launches keep native rules.
const createSpawnLifecycleConsumer = () => {
  const dispatcher = require('./spawnDispatch').createSpawnDispatcher()
  const admit = request => {
    validateRequest(request)
    const record = readReceipt(request)
    if (!record || record.sessionId !== request.sessionId || record.requestId !== request.requestId) {
      throw transportError('invalid_contract', 'Native spawn receipt is unavailable')
    }
  }
  return createLifecycleConsumer({ transport, subject: transport.spawnSubject, name: 'harness-native-spawn',
    valid: request => Boolean(validateRequest(request)), admit,
    onEvent: async request => {
      const record = readReceipt(request)
      if (record?.reply || record?.state !== 'pending') return
      dispatcher.dispatch(request)
    },
    recover: async accept => {
      for (const session of require('../store/sessionList').listSessions(config.writeDir)) {
        const record = readJson(require('node:path').join(paths.sessionDir(session.id, config.writeDir), 'spawn-request.json'))
        if (record?.state === 'pending') await accept({ version: record.version, requestId: record.requestId, sessionId: record.sessionId })
      }
    },
  })
}

// Keep the synchronous caller's file lease and reply contract. A local durable
// notification and the existing request/reply worker share the same dispatcher
// receipt, so either may deliver first without authorizing a second launch.
const main = async () => {
  const request = validateRequest(JSON.parse(fs.readFileSync(0, 'utf8')))
  const publisher = createLifecyclePublisher({ transport, subject: transport.spawnSubject, name: 'harness-spawn-publisher' })
  const codec = JSONCodec()
  const deadline = Date.now() + transport.timeout
  let connection = null
  let reply = null
  let error = transportError('broker_unavailable', 'Local spawn delivery is unavailable')
  let attempt = 0
  let published = false
  try {
    while (Date.now() < deadline) {
      const record = readReceipt(request)
      if (record?.reply) {
        reply = record.reply
        break
      }
      try {
        if (!published) {
          const receipt = await publisher.publish(request)
          withRecord(request, (current, save) => {
            if (current?.state === 'pending' && !current.reply) save({ ...current, transportReceipt: receipt })
          })
          published = true
        }
        if (!connection || connection.isClosed()) connection = await connect({ servers: transport.servers,
          name: 'harness-spawn-request', timeout: Math.min(2000, Math.max(1, deadline - Date.now())), reconnect: false })
        const message = await connection.request(transport.subject, codec.encode(request), {
          timeout: Math.min(2000, Math.max(1, deadline - Date.now())),
        })
        reply = codec.decode(message.data)
        validateReply(reply, request)
        break
      } catch (cause) {
        error = cause
        if (reply) break
      }
      const remaining = deadline - Date.now()
      if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(retryDelay(attempt++), remaining, 1000)))
    }
    reply ||= readReceipt(request)?.reply || { version: VERSION, requestId: request.requestId,
      sessionId: request.sessionId, ok: false, error: serializeError(error) }
  } finally {
    await publisher.close()
    await connection?.close()
  }
  process.stdout.write(JSON.stringify(reply))
}

if (require.main === module) main().catch(error => {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
})

module.exports = { createSpawnLifecycleConsumer }
