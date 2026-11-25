const { spawn } = require('node:child_process')
const config = require('./config')

const engineError = (status, message) => Object.assign(new Error(message), { status })

const createEngine = () => {
  let child = null
  let ready = false
  let stopped = false
  let terminating = false
  let pending = null
  let timer = null
  let killTimer = null
  let retryAt = 0
  let header = Buffer.alloc(0)
  let audio = null
  let offset = 0

  const settle = (error, result) => {
    clearTimeout(timer)
    timer = null
    const request = pending
    pending = null
    if (error) request?.reject(error)
    else request?.resolve(result)
  }

  const fail = error => {
    terminating = true
    ready = false
    settle(error)
    // Do not admit another request until the failed process has actually exited.
    child?.kill('SIGKILL')
  }

  const receive = data => {
    if (terminating || stopped) return
    while (data.length) {
      if (audio) {
        const length = Math.min(data.length, audio.length - offset)
        data.copy(audio, offset, 0, length)
        offset += length
        data = data.subarray(length)
        if (offset === audio.length) {
          const result = audio
          audio = null
          offset = 0
          settle(null, result)
        }
        continue
      }
      const newline = data.indexOf(10)
      const length = newline < 0 ? data.length : newline
      if (header.length + length > 4096) throw new Error('Oversized worker header')
      header = Buffer.concat([header, data.subarray(0, length)])
      if (newline < 0) return
      data = data.subarray(newline + 1)
      const message = JSON.parse(header.toString('utf8'))
      header = Buffer.alloc(0)
      if (message.ready === true && !ready && !pending) {
        clearTimeout(timer)
        timer = null
        ready = true
      } else if (pending && typeof message.error === 'string') {
        settle(engineError([413, 502, 503].includes(message.status) ? message.status : 502, message.error))
      } else if (pending && Number.isSafeInteger(message.audioBytes) && message.audioBytes >= 44 && message.audioBytes <= config.maxAudioBytes) {
        audio = Buffer.allocUnsafe(message.audioBytes)
      } else {
        throw new Error('Unexpected worker response')
      }
    }
  }

  const start = () => {
    if (child || stopped || Date.now() < retryAt) return
    ready = false
    terminating = false
    header = Buffer.alloc(0)
    audio = null
    offset = 0
    child = spawn(config.python, ['-u', config.consumer], { stdio: ['pipe', 'pipe', 'inherit'] })
    timer = setTimeout(() => fail(engineError(503, 'Kokoro model loading timed out')), config.startupTimeoutMs)
    child.stdout.on('data', data => {
      try {
        receive(data)
      } catch (error) {
        process.stderr.write(`Kokoro worker protocol: ${error.message}\n`)
        fail(engineError(502, 'Kokoro returned an invalid worker response'))
      }
    })
    child.stdin.on('error', () => fail(engineError(503, 'Kokoro worker input closed')))
    child.on('error', error => {
      process.stderr.write(`Kokoro worker: ${error.message}\n`)
      fail(engineError(503, 'Kokoro Python worker could not start. Run make install'))
    })
    child.once('close', () => {
      ready = false
      settle(engineError(503, 'Kokoro Python worker stopped'))
      clearTimeout(killTimer)
      child = null
      audio = null
      header = Buffer.alloc(0)
      retryAt = Date.now() + 5000
    })
  }

  const synthesize = request => {
    start()
    if (!ready) return Promise.reject(engineError(503, 'Kokoro is loading or unavailable. Try again shortly'))
    if (pending) return Promise.reject(engineError(503, 'Kokoro is busy. Try again shortly'))
    return new Promise((resolve, reject) => {
      pending = { resolve, reject }
      timer = setTimeout(() => fail(engineError(504, 'Kokoro synthesis timed out. Try shorter text')), config.timeoutMs)
      child.stdin.write(`${JSON.stringify(request)}\n`)
    })
  }

  const stop = () => {
    stopped = true
    ready = false
    settle(engineError(503, 'Kokoro is shutting down'))
    if (!child) return
    child.kill('SIGTERM')
    killTimer = setTimeout(() => child?.kill('SIGKILL'), 3000)
  }

  return { start, synthesize, stop, status: () => ({ ready, busy: Boolean(pending) }) }
}

module.exports = createEngine
