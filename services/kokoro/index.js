const express = require('express')
const config = require('./config')
const catalog = require('./voices.json')
const createEngine = require('./engine')
const createSynthesize = require('./routes/synthesize')
const createVoices = require('./routes/voices')
const createHealthz = require('./routes/healthz')

const createKokoro = () => {
  if (!catalog.some(voice => voice.id === config.defaultVoice)) throw new Error('KOKORO_VOICE must be a voice from voices.json')
  const engine = createEngine()
  const app = express()
  app.disable('x-powered-by')
  app.get(['/healthz', '/kokoro/healthz'], createHealthz(engine))
  app.get(['/voices', '/kokoro/voices'], createVoices(engine))
  app.post(['/synthesize', '/kokoro/synthesize'], express.json({ limit: '32kb', inflate: false }), createSynthesize(engine))
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    res.set('Cache-Control', 'no-store')
    const status = error.type === 'entity.too.large' ? 413 : error.status === 415 ? 415 : 400
    return res.status(status).json({ error: 'Send valid, uncompressed UTF-8 JSON (maximum 32 KiB)' })
  })

  const start = () => {
    const server = app.listen(config.port, config.host, () => {
      process.stdout.write(`Kokoro listening on http://${config.host}:${config.port}\n`)
      engine.start().catch(error => process.stderr.write(`Kokoro queue: ${error.message}\n`))
    })
    const stop = () => {
      engine.stop()
      server.close()
      server.closeAllConnections()
    }
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
    server.once('error', error => {
      process.stderr.write(`${error.message}\n`)
      process.exitCode = 1
      stop()
    })
    server.once('close', () => {
      process.removeListener('SIGTERM', stop)
      process.removeListener('SIGINT', stop)
    })
    return server
  }
  return { start }
}

if (require.main === module) createKokoro().start()

module.exports = createKokoro
