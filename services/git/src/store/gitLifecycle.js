const { spawn } = require('node:child_process')
const path = require('node:path')

const HARNESS_DIR = path.resolve(__dirname, '../../../harness')
const WORKER = 'src/harness/gitWorker.js'
const EVENT_TIMEOUT = 30_000

// Each mutation has one private channel. Requests are sequential so a pre-action
// can stop the command before the next handler sees it.
const createWorker = () => {
  const worker = spawn('./scripts/run-with-env-dir', ['./env-dir', process.execPath, WORKER], {
    cwd: HARNESS_DIR,
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  })
  let pending
  let failure

  const fail = (error) => {
    failure = failure || error
    pending?.reject(failure)
  }
  worker.on('error', fail)
  worker.on('disconnect', () => fail(new Error('Git plugin worker disconnected')))
  worker.on('message', (reply) => pending?.resolve(reply))

  const request = async (message) => {
    if (failure) throw failure
    const timer = setTimeout(() => {
      fail(new Error(`Git plugin timed out during ${message.event || 'initialization'}`))
      worker.kill('SIGKILL')
    }, EVENT_TIMEOUT)
    try {
      return await new Promise((resolve, reject) => {
        pending = { resolve, reject }
        worker.send(message, (error) => {
          if (error) fail(error)
        })
      })
    } finally {
      clearTimeout(timer)
      pending = null
    }
  }

  const close = () => {
    if (worker.connected) worker.disconnect()
  }
  return { request, close }
}

const withLifecycle = async (context, execute) => {
  const worker = createWorker()
  const responses = []
  try {
    const ready = await worker.request({ type: 'prepare', context })
    if (ready.error) throw new Error(ready.error)
    const events = new Set(ready.events)
    if (!events.size) worker.close()

    const dispatch = async (event, result) => {
      if (!events.has(event)) return
      const reply = await worker.request({ type: 'dispatch', event, ...result })
      if (reply.error) throw Object.assign(new Error(reply.error), { httpStatus: 422 })
      responses.push(...reply.responses)
    }
    const pre = (event) => dispatch(event)
    const post = async (event, result) => {
      try {
        await dispatch(event, result)
      } catch (error) {
        // Git has succeeded. Reporting a failed mutation could cause a retry.
        responses.push({ plugin: 'harness', event, error: error.message })
      }
    }
    const has = (event) => events.has(event)
    const response = await execute({ pre, post, has })
    if (responses.length) response.lifecycle = responses
    return response
  } finally {
    worker.close()
  }
}

module.exports = { withLifecycle }
