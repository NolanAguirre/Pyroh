const express = require('express')
const config = require('./lib/config')
const { createMcpRoute } = require('./routes/mcp')

const createApp = () => {
  const app = express()
  app.get('/health', require('./routes/health'))
  app.all('/mcp/dev-ids/:workspaceId{/:sessionId}', require('./routes/devIds'))
  app.all('/mcp/agents/:token', express.json({ limit: '4mb' }), require('./routes/agents'))
  app.all('/mcp/vision/:token', express.json({ limit: '4mb', inflate: false }), require('./routes/vision'))
  app.all('/mcp/:token', express.json({ limit: '64kb', inflate: false }), createMcpRoute())
  app.use((err, _req, res, _next) => {
    const status = err.status || 500
    res.status(status).json({ error: status === 400 ? 'Invalid JSON request' : status === 413 ? 'Request body too large' : 'Request failed' })
  })
  return app
}

const start = () => {
  const server = createApp().listen(config.port, config.host, () => {
    console.log(`harness-mcp listening on http://${config.host}:${config.port}`)
  })
  const shutdown = () => {
    server.close(() => process.exit(0))
    server.closeAllConnections()
    setTimeout(() => process.exit(1), 5000).unref()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  return server
}

if (require.main === module) start()

module.exports = { createApp, start }
