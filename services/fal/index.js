import express from 'express'
import { config } from './lib/config.js'
import createHealth from './routes/health.js'
import createProxy from './routes/proxy.js'

const createFal = () => {
  const app = express()
  const proxy = createProxy(config)
  app.disable('x-powered-by')
  app.disable('etag')
  app.get('/healthz', createHealth(config))
  app.all('/api/proxy', proxy.handle)
  app.use((request, response) => response.status(404).json({ error: 'Route not found' }))
  app.use((error, request, response, next) => {
    if (response.headersSent) return next(error)
    if (error.type === 'entity.too.large') return response.status(413).json({ error: 'Request body exceeds 32 MiB' })
    if (error.status === 415) return response.status(415).json({ error: 'Send uncompressed application/json' })
    if (error.status === 400) return response.status(400).json({ error: 'Invalid request body' })
    console.error('FAL request failed')
    return response.status(500).json({ error: 'Internal server error' })
  })

  const start = () => {
    const server = app.listen(config.port, config.host, () => {
      console.log(`fal listening on ${config.host}:${config.port}`)
    })
    const stop = () => {
      proxy.stop()
      server.close()
      server.closeAllConnections()
    }
    server.once('error', () => {
      console.error('FAL service could not listen')
      process.exitCode = 1
      stop()
    })
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    server.once('close', () => {
      process.removeListener('SIGINT', stop)
      process.removeListener('SIGTERM', stop)
    })
    return server
  }

  return { start }
}

createFal().start()
