const express = require('express')
const config = require('./config')
const createEngine = require('./engine')
const createRun = require('./routes/run')
const options = require('./routes/options')
const createHealthz = require('./routes/healthz')

const createKokoro = () => {
  const engine = createEngine()
  const app = express()
  app.disable('x-powered-by')
  app.get(['/healthz', '/kokoro/healthz'], createHealthz(engine))
  app.get(['/options', '/kokoro/options'], options)
  app.post(['/run', '/kokoro/run'], express.json({ limit: config.maxJsonBytes, inflate: false }), createRun(engine))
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
