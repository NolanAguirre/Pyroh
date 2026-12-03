const express = require('express')
const config = require('./lib/config')

const app = express()

app.all('/health', require('./routes/health'))
// Prefetch ids may be reclaimed. Tool-issued ids must remain reserved.
// Prefetch accepts ?dir=<absolute workspace path> and imports that source first.
app.all('/ids/:workspaceId{/:sessionId}', require('./routes/ids'))
app.all('/issue/:workspaceId{/:sessionId}', require('./routes/issue'))

app.use((_req, res) => {
  res.status(404).json({ error: 'expected /ids/<workspaceId>[/<sessionId>] or /issue/<workspaceId>[/<sessionId>]' })
})

app.use((err, _req, res, _next) => {
  console.error(err)
  if (res.headersSent) return
  res.status(500).json({ error: err.message })
})

const server = app.listen(config.port, config.host, () => {
  console.log(`Development ID API running at http://${config.host}:${config.port} (db ${config.dbFile})`)
})

const shutdown = (signal) => {
  console.log(`Received ${signal}, shutting down`)
  server.close(() => process.exit(0))
  server.closeAllConnections()
  setTimeout(() => process.exit(1), 5000).unref()
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
