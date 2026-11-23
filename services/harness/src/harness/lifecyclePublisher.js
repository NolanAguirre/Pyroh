const { connect, JSONCodec } = require('nats')

const createLifecyclePublisher = ({ transport, subject, name }) => {
  const timeout = Math.min(transport.timeout, 5000)
  const codec = JSONCodec()
  let connection = null
  let statuses = null
  let monitor = null
  let closing = null
  let serverError = null
  let stopped = false

  const bounded = async (operation, work) => {
    let timer
    try {
      return await Promise.race([
        Promise.resolve().then(work),
        new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`NATS lifecycle ${operation} timed out`)), timeout)
        }),
      ])
    } finally { clearTimeout(timer) }
  }

  const startClose = () => {
    if (connection && !closing) closing = Promise.resolve().then(() => connection.close())
    return closing
  }

  // Cleanup must never delay release of the publisher's file lease.
  const dispose = () => {
    stopped = true
    // NATS 2.x status() returns a queued iterator that close() does not stop.
    statuses?.stop()
    startClose()?.catch(() => {})
  }

  // The outbox pump serializes calls. Only transport work is raced against a
  // deadline, so no timed-out task can resume deleting records after unlock.
  const publish = async payload => {
    if (stopped) throw new Error('Lifecycle publisher is closed')
    if (!connection) {
      await bounded('connect', async () => {
        const active = await connect({ servers: transport.servers, name, timeout, reconnect: false })
        if (stopped) {
          // connect() has no abort signal. Dispose a connection arriving late.
          Promise.resolve().then(() => active.close()).catch(() => {})
          return
        }
        connection = active
        statuses = active.status()
        monitor = (async () => {
          for await (const status of statuses) {
            if (status.type === 'error') serverError = new Error(String(status.data))
          }
        })().catch(error => { serverError = error })
        active.closed().then(error => { if (error) serverError = error }).catch(error => { serverError = error })
      })
    }
    if (stopped) throw new Error('Lifecycle publisher is closed')
    if (serverError) throw serverError
    connection.publish(subject, codec.encode(payload))
    await bounded('publish', () => connection.flush())
    if (serverError) throw serverError
  }

  const close = async () => {
    stopped = true
    try {
      await bounded('shutdown', async () => {
        await startClose()
        statuses?.stop()
        await monitor
        if (serverError) throw serverError
      })
    } finally { dispose() }
  }

  return { publish, close, dispose }
}

module.exports = { createLifecyclePublisher }
