const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const { connect, JSONCodec } = require('nats')
const { createLifecycleConsumer, recoverNativeEvents } = require('../src/harness/lifecycleConsumer')

test('native recovery yields between receipts and skips remote and legacy entries', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-replay-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const paths = require('../src/store/paths')
  const root = paths.rememberLegacySession('s_test', dir)
  fs.mkdirSync(path.join(root, 'runs'), { recursive: true })
  fs.mkdirSync(path.join(root, 'phase-1'))
  const events = [{ eventId: 'first' }, { eventId: 'second' }]
  fs.writeFileSync(path.join(root, 'runs', 'run.json'), JSON.stringify({ lifecycleEvents: [
    { event: events[0] }, { event: events[1] }, { eventId: 'legacy' },
    { event: { eventId: 'remote' }, distributedRoute: {} },
  ] }))
  fs.writeFileSync(path.join(root, 'phase-1', 'step.json'), JSON.stringify({ lifecycleEvents: [{ event: { eventId: 'step' } }] }))
  t.mock.method(require('../src/store/sessionList'), 'listSessionsAsync', async () => [{ id: 's_test' }])
  let yielded = false
  const seen = []
  await recoverNativeEvents({ transport: { writeDir: dir }, kind: 'run', admit: async event => {
    if (event.eventId === 'first') setImmediate(() => { yielded = true })
    if (event.eventId === 'second') assert.equal(yielded, true, 'replay must let the event loop run between receipts')
    seen.push(event.eventId)
  } })
  assert.deepEqual(seen, ['first', 'second', 'step'])
})

test('lifecycle consumer starts and recovers transient failures on the installed NATS server', {
  skip: spawnSync('nats-server', ['--version']).status !== 0 ? 'nats-server is not installed' : false,
  timeout: 20000,
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-nats-test-'))
  const broker = spawn('nats-server', ['-js', '-a', '127.0.0.1', '-p', '-1', '-sd', path.join(dir, 'broker')], {
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let consumer
  let connection
  t.after(async () => {
    await consumer?.stop()
    await connection?.close()
    if (broker.exitCode === null) {
      const exited = once(broker, 'exit')
      broker.kill('SIGTERM')
      await exited
    }
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const port = await new Promise((resolve, reject) => {
    let output = ''
    broker.stderr.on('data', chunk => {
      output += chunk
      const match = output.match(/Listening for client connections on 127\.0\.0\.1:(\d+)/)
      if (match) resolve(Number(match[1]))
    })
    broker.once('error', reject)
    broker.once('exit', code => reject(new Error(`NATS exited ${code}: ${output}`)))
  })
  const transport = {
    servers: `nats://127.0.0.1:${port}`, writeDir: dir, peerId: 'test', prefix: 'harness.test',
    stream: 'HARNESS_TEST', timeout: 3000, maxBytes: 8 * 1024 * 1024,
    maxMessages: 1000, inboxBytes: 8 * 1024 * 1024, maxDeliveries: 5,
  }
  let attempts = 0
  let delivered
  let failed
  const firstAttempt = new Promise(resolve => { failed = resolve })
  const applied = new Promise(resolve => { delivered = resolve })
  consumer = createLifecycleConsumer({
    transport, subject: 'harness.test.run', name: 'test-consumer', valid: () => true,
    admit: async () => {}, recover: async () => {},
    onEvent: async event => {
      attempts += 1
      if (attempts === 1) {
        failed()
        throw Object.assign(new Error('temporary failure'), { code: 'content_pending' })
      }
      delivered(event)
    },
  })
  consumer.start()
  connection = await connect({ servers: transport.servers })
  const deadline = Date.now() + 8000
  while (consumer.status().state !== 'ready') {
    assert.ok(Date.now() < deadline, JSON.stringify(consumer.status()))
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const manager = await connection.jetstreamManager()
  const info = await manager.consumers.info(transport.stream, consumer.status().durable)
  assert.equal(info.config.max_deliver, -1)
  const event = { sessionId: 's_test', requestId: 'r_test' }
  await connection.jetstream().publish('harness.test.run', JSONCodec().encode(event))
  // An admitted transient failure remains pending locally until replay/retry.
  await firstAttempt
  await consumer.stop()
  consumer = createLifecycleConsumer({
    transport, subject: 'harness.test.run', name: 'test-consumer', valid: () => true,
    admit: async () => {}, recover: async () => {},
    onEvent: async value => { attempts += 1; delivered(value) },
  })
  await new Promise(resolve => setTimeout(resolve, 1100))
  consumer.start()
  assert.deepEqual(await applied, event)
  assert.equal(attempts, 2)
})
