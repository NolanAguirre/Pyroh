const express = require('express')
const { timingSafeEqual } = require('node:crypto')
const config = require('./lib/config')
const { createQueue } = require('./lib/queue')
const { errorEnvelope } = require('./lib/errors')
const health = require('./routes/health')
const models = require('./routes/models')
const createResponse = require('./routes/create-response')
const retrieveResponse = require('./routes/retrieve-response')

const start = async () => {
  process.umask(0o007)
  const queue = createQueue()
  await queue.initialize()
  const app = express()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })
  health(app)
  app.use((req, res, next) => {
    if (!config.apiKey) return next()
    const actual = Buffer.from(req.get('authorization') || '')
    const expected = Buffer.from(`Bearer ${config.apiKey}`)
    if (actual.length === expected.length && timingSafeEqual(actual, expected)) return next()
    res.status(401).json(errorEnvelope('Invalid API key', 'authentication_error', null, 'invalid_api_key'))
  })
  app.use(express.json({ limit: config.maxRequestBytes, strict: false, inflate: false }))
  models(app)
  createResponse(app, queue)
  retrieveResponse(app, queue)
  app.use((req, res) => {
    res.status(404).json(errorEnvelope('Endpoint not supported', 'invalid_request_error', null, 'not_found'))
  })
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    const status = error.status || 500
    if (status >= 500) console.error('qwen4 API error:', error.message)
    const message = error.type === 'entity.too.large' ? 'Request body exceeds the size limit'
      : error.type === 'entity.parse.failed' ? 'Invalid JSON body'
        : status >= 500 ? 'Internal server error' : error.message
    res.status(status).json(errorEnvelope(message, status >= 500 ? 'server_error' : 'invalid_request_error', error.param, error.code))
  })
  const server = app.listen(config.port, config.host, () => console.log(`qwen4 API listening on ${config.host}:${config.port}`))
  server.on('error', (error) => {
    console.error(error.message)
    process.exitCode = 1
  })
  const shutdown = () => {
    server.close()
    setTimeout(() => server.closeAllConnections(), 10000).unref()
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}

start().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
