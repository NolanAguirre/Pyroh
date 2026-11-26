const express = require('express')
const config = require('./config')
const createEngine = require('./engine')
const createSynthesize = require('./routes/synthesize')
const createVoices = require('./routes/voices')
const createHealthz = require('./routes/healthz')

const createWavenet = () => {
  const engine = createEngine()
  const app = express()
  app.disable('x-powered-by')
  app.get(['/healthz', '/wavenet/healthz'], createHealthz(engine))
  app.get(['/voices', '/wavenet/voices'], createVoices(engine))
  app.post(['/synthesize', '/wavenet/synthesize'], express.json({ limit: '32kb', inflate: false }), createSynthesize(engine))
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    res.set('Cache-Control', 'no-store')
    const status = error.type === 'entity.too.large' ? 413 : error.status === 415 ? 415 : 400
    return res.status(status).json({ error: 'Send valid, uncompressed UTF-8 JSON (maximum 32 KiB)' })
  })

  const start = () => {
    const server = app.listen(config.port, config.host, () => {
      process.stdout.write(`WaveNet listening on http://${config.host}:${config.port}\n`)
    })
    server.requestTimeout = 20000
    server.headersTimeout = 10000
    server.timeout = config.timeoutMs + 20000
    server.keepAliveTimeout = 5000
    server.maxConnections = 64
    server.maxRequestsPerSocket = 100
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

if (require.main === module) createWavenet().start()

module.exports = createWavenet
