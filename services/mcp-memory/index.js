const express = require('express')
const config = require('./lib/config')
const { parseError } = require('./lib/mcp-route')
const registerHealth = require('./routes/health')
const registerDirect = require('./routes/direct')
const registerEnableDirect = require('./routes/enable-direct')
const registerExtraction = require('./routes/extraction')

const app = express()

registerHealth(app)
registerEnableDirect(app)
registerDirect(app)
registerExtraction(app)

app.use((_req, res) => {
  res.status(404).json({ error: 'unknown route' })
})

app.use((err, _req, res, _next) => {
  if (err instanceof URIError && err.status === 400) {
    res.status(400).json({ error: 'invalid path' })
    return
  }
  if (err.type === 'entity.parse.failed') {
    res.status(400).json(parseError)
    return
  }
  if (err.type === 'entity.too.large' || err.status === 413) {
    res.status(413).json({ error: 'request body too large' })
    return
  }
  console.error(err)
  if (res.headersSent) return
  res.status(500).json({ error: err.message })
})

const server = app.listen(config.port, config.host, () => {
  console.log(`mcp-memory running at http://${config.host}:${config.port}/mcp (memories in ${config.writeDir})`)
})

const shutdown = (signal) => {
  console.log(`Received ${signal}, shutting down`)
  server.close(() => process.exit(0))
  server.closeAllConnections()
  setTimeout(() => process.exit(1), 5000).unref()
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
