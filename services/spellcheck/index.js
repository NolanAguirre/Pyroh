const express = require('express')
const { checkText, loadSpell } = require('./lib/check')
const remote = require('./lib/remote')
const { sweepDone } = require('./lib/queue')
const { sweepGenerations } = require('./lib/generation')
const generate = require('./routes/generate')
const generationStatus = require('./routes/generation-status')

const PORT = Number(process.env.PORT || 6010)
const HOST = process.env.HOST || 'localhost'
const JOB_TIMEOUT_MS = Number(process.env.JOB_TIMEOUT_MS || 20000)
const QUEUE_DIR = process.env.QUEUE_DIR
const SWEEP_INTERVAL_MS = 60000

const app = express()

app.use(express.json({ limit: '1mb' }))

app.get(['/health', '/spellcheck/health'], (_req, res) => {
  res.json({ status: 'ok', queue_dir: remote.enabled ? null : QUEUE_DIR || null })
})

// Body: { text, triggers: [{ start, end }], ignore: [word], first }.
// Replies { text, fixes }; any failure replies with the text unchanged.
app.post(['/check', '/spellcheck/check'], async (req, res) => {
  const { text, triggers, ignore, first } = req.body || {}
  if (typeof text !== 'string') return res.status(400).json({ error: 'text must be a string' })
  const controller = new AbortController()
  const disconnect = () => controller.abort()
  res.once('close', disconnect)
  try {
    res.json(await checkText(text, {
      triggers: Array.isArray(triggers) ? triggers : [],
      ignore: Array.isArray(ignore) ? ignore : [],
      first: first !== false,
      timeoutMs: JOB_TIMEOUT_MS,
      signal: controller.signal,
    }))
  } catch (error) {
    console.error('spellcheck failed:', error)
    res.json({ text, fixes: [] })
  } finally {
    res.off('close', disconnect)
  }
})

app.post(['/generate', '/spellcheck/generate'], generate)
app.get(['/generate/:id', '/spellcheck/generate/:id'], generationStatus)
app.use(['/generate', '/spellcheck/generate'], (error, _req, res, _next) => {
  res.status(error.status || 500).json({ error: error.message })
})

loadSpell().catch((error) => console.error('dictionary load failed:', error))
if (!remote.enabled) {
  setInterval(() => sweepDone(SWEEP_INTERVAL_MS).catch(() => {}), SWEEP_INTERVAL_MS).unref()
}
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
