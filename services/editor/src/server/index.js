const express = require('express')
const config = require('../config')
const fsRoutes = require('./fsRoutes')
const uploadRoute = require('./routes/upload')
const startUploadRoute = require('./routes/startUpload')
const appendUploadRoute = require('./routes/appendUpload')
const cancelUploadRoute = require('./routes/cancelUpload')
const createMcp = require('./routes/mcp')

const createApp = () => {
  const app = express()
  app.all('/mcp', createMcp(config))
  app.use('/api/editor', uploadRoute)
  app.use('/api/editor', startUploadRoute, appendUploadRoute, cancelUploadRoute)
  app.use('/api/editor', fsRoutes)
  app.use((err, _req, res, _next) => {
    res.status(err.status || 500).json({ error: err.message || String(err) })
  })
  app.get('/health', (_req, res) => res.json({ ok: true }))
  return app
}

const start = () => createApp().listen(config.port, config.host, () => {
  process.stdout.write(`editor API listening on http://${config.host}:${config.port}\n`)
  process.stdout.write(`write-dir: ${config.writeDir}\n`)
})

if (require.main === module) start()

module.exports = { createApp, start }
