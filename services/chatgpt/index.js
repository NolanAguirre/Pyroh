import express from 'express'
import pg from 'pg'
import health from './routes/health.js'

const HOST = process.env.HOST || 'localhost'
const PORT = Number(process.env.PORT || 6014)
const DATABASE_URL = process.env.DATABASE_URL

const pool = new pg.Pool({
  connectionString: DATABASE_URL,
  max: 5,
  connectionTimeoutMillis: 3000,
  idleTimeoutMillis: 10000,
  query_timeout: 3000,
  statement_timeout: 3000,
})

pool.on('error', () => console.error('Database connection unavailable'))

const app = express()
app.disable('x-powered-by')
app.get('/healthz', health(pool))

const server = app.listen(PORT, HOST, () => {
  console.log(`chatgpt listening on ${HOST}:${PORT}`)
})

let stopping = false

const shutdown = () => {
  if (stopping) return
  stopping = true

  const timeout = setTimeout(() => process.exit(1), 10000)
  timeout.unref()

  server.close(async (error) => {
    try {
      await pool.end()
      process.exitCode = error ? 1 : 0
    } catch {
      console.error('Service shutdown failed')
      process.exitCode = 1
    } finally {
      clearTimeout(timeout)
    }
  })
  server.closeIdleConnections()
}

server.on('error', () => {
  console.error('Service could not listen')
  shutdown()
})

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
