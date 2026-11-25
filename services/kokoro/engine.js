const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const config = require('./config')

const POLL_MS = 50
const RETENTION_MS = 60 * 60 * 1000
const JOB_FILE = /^\d+-[0-9a-f-]{36}\.json(?:\.wav|\.tmp)?$/

const engineError = (status, message) => Object.assign(new Error(message), { status })
const pause = () => new Promise(resolve => setTimeout(resolve, POLL_MS))
const remove = file => fs.unlink(file).catch(error => {
  if (error.code !== 'ENOENT') process.stderr.write(`Kokoro queue cleanup: ${error.message}\n`)
})
const read = async file => {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

const createEngine = () => {
  let stopped = false
  let starting = null
  let sweepTimer = null
  const file = (state, name) => path.join(config.queueDir, state, name)

  const sweep = async () => {
    const cutoff = Date.now() - RETENTION_MS
    for (const state of ['tmp', 'pending', 'done', 'failed']) {
      for (const name of await fs.readdir(file(state, ''))) {
        if (!JOB_FILE.test(name)) continue
        const target = file(state, name)
        try {
          if ((await fs.stat(target)).mtimeMs < cutoff) await remove(target)
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
        }
      }
    }
  }

  const start = () => {
    if (stopped) return Promise.reject(engineError(503, 'Kokoro is shutting down'))
    if (!starting) {
      starting = Promise.all(['tmp', 'pending', 'processing', 'done', 'failed'].map(state =>
        fs.mkdir(file(state, ''), { recursive: true })
      )).then(() => {
        if (stopped) return
        const cleanup = () => sweep().catch(error => process.stderr.write(`Kokoro queue sweep: ${error.message}\n`))
        sweepTimer = setInterval(cleanup, 60000)
        sweepTimer.unref()
        return cleanup()
      }).catch(error => {
        starting = null
        throw error
      })
    }
    return starting
  }

  const synthesize = async request => {
    const name = `${Date.now()}-${randomUUID()}.json`
    const temporary = file('tmp', `${name}.tmp`)
    const pending = file('pending', name)
    const done = file('done', name)
    const failed = file('failed', name)
    const audioPath = file('done', `${name}.wav`)
    const deadline = Date.now() + config.timeoutMs
    try {
      await start()
      if (stopped) throw engineError(503, 'Kokoro is shutting down')
      const handle = await fs.open(temporary, 'wx', 0o660)
      try {
        await handle.writeFile(JSON.stringify({ ...request, enqueued_at: new Date().toISOString(), expires_at: deadline }))
        await handle.sync()
      } finally {
        await handle.close()
      }
      await fs.rename(temporary, pending)
      while (Date.now() < deadline) {
        if (stopped) throw engineError(503, 'Kokoro is shutting down')
        const raw = await read(done) ?? await read(failed)
        if (raw !== null) {
          try {
            let result
            try {
              result = JSON.parse(raw).result
            } catch {
              throw engineError(502, 'Kokoro returned an invalid queue result')
            }
            if (typeof result?.error === 'string') {
              throw engineError([413, 502, 503, 504].includes(result.status) ? result.status : 502, result.error)
            }
            if (!Number.isSafeInteger(result?.audioBytes) || result.audioBytes < 44 || result.audioBytes > config.maxAudioBytes) {
              throw engineError(502, 'Kokoro returned invalid audio')
            }
            try {
              const size = (await fs.stat(audioPath)).size
              if (result.audioBytes !== size) throw new Error('Audio size mismatch')
              return await fs.readFile(audioPath)
            } catch {
              throw engineError(502, 'Kokoro returned missing or invalid audio')
            }
          } finally {
            await Promise.all([remove(done), remove(failed), remove(audioPath)])
          }
        }
        await pause()
      }
      // An already claimed job expires in the consumer; its late files are swept.
      await remove(pending)
      throw engineError(504, 'Kokoro synthesis timed out. Try shorter text')
    } catch (error) {
      if (error.status) throw error
      process.stderr.write(`Kokoro queue: ${error.message}\n`)
      throw engineError(503, 'Kokoro queue is unavailable. See the service log')
    } finally {
      await remove(temporary)
    }
  }

  const status = async () => {
    try {
      const worker = JSON.parse(await read(path.join(config.queueDir, 'consumer.json')))
      const live = !stopped && Number.isFinite(worker?.updated_at) && Math.abs(Date.now() - worker.updated_at) < 5000
      return { ready: Boolean(live && worker.ready), busy: Boolean(live && worker.busy) }
    } catch {
      return { ready: false, busy: false }
    }
  }

  const stop = () => {
    stopped = true
    clearInterval(sweepTimer)
  }

  return { start, synthesize, stop, status }
}

module.exports = createEngine
