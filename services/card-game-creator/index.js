import express from 'express'
import { config } from './lib/config.js'
import createDatabase from './lib/database.js'
import healthz from './routes/healthz.js'

const database = createDatabase(config.databaseUrl)
const app = express()

app.disable('x-powered-by')
app.get('/healthz', healthz(database))

const server = app.listen(config.port, config.host, () => {
  console.log(`card-game-creator listening on ${config.host}:${config.port}`)
})

let stopping = false

const shutdown = async () => {
  if (stopping) return
  stopping = true

  const timeout = setTimeout(() => {
    console.error('card-game-creator shutdown timed out')
    process.exit(1)
  }, 10000)
  timeout.unref()

  try {
    await new Promise((resolve, reject) => {
      if (!server.listening) return resolve()
      server.close(error => error ? reject(error) : resolve())
    })
  } catch {
    console.error('card-game-creator HTTP shutdown failed')
    process.exitCode = 1
  }

  try {
    await database.close()
  } catch {
    console.error('card-game-creator database shutdown failed')
    process.exitCode = 1
  } finally {
    clearTimeout(timeout)
  }
}

server.on('error', () => {
  console.error('card-game-creator could not listen')
  process.exitCode = 1
  shutdown()
})

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
