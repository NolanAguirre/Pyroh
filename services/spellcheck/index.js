const express = require('express')
const { sweepGenerations } = require('./lib/generation')
const health = require('./routes/health')
const generate = require('./routes/generate')
const generationStatus = require('./routes/generation-status')

const PORT = Number(process.env.PORT || 6010)
const HOST = process.env.HOST || 'localhost'
const SWEEP_INTERVAL_MS = 60000

const app = express()

app.use(express.json({ limit: '1mb' }))

app.get(['/health', '/spellcheck/health'], health)
app.post(['/generate', '/spellcheck/generate'], generate)
app.get(['/generate/:id', '/spellcheck/generate/:id'], generationStatus)
app.use(['/generate', '/spellcheck/generate'], (error, _req, res, _next) => {
  res.status(error.status || 500).json({ error: error.message })
})

setInterval(() => sweepGenerations().catch((error) => console.error('generation cleanup failed:', error)), SWEEP_INTERVAL_MS).unref()

const server = app.listen(PORT, HOST, () => {
  console.log(`spellcheck running at http://${HOST}:${PORT}`)
})

let stopping = false
const shutdown = (signal) => {
  if (stopping) {
    process.exit(1)
    return
  }
  stopping = true
  console.log(`Received ${signal}, shutting down`)
  server.close(() => process.exit(0))
  server.closeAllConnections()
  setTimeout(() => process.exit(1), 8000).unref()
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
