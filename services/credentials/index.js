import { once } from 'node:events'
import { lstatSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { createStore } from './lib/store.js'
import { health } from './routes/health.js'

const runtime = fileURLToPath(new URL('./runtime', import.meta.url))
const pool = new pg.Pool({ max: 8, connectionTimeoutMillis: 5000, application_name: 'credentials' })
const server = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/healthz') return health(response)
  response.writeHead(404)
  response.end()
})
let store
let stopping = false

const stop = async code => {
  if (stopping) return
  stopping = true
  process.exitCode = code
  if (server.listening) await new Promise(resolve => server.close(resolve))
  store?.close()
  await pool.end()
}

const fail = () => {
  console.error('credentials unavailable. Check the database, key directory and private socket configuration.')
  stop(1).catch(() => process.exit(1))
}

const start = async () => {
  process.umask(0o077)
  mkdirSync(runtime, { recursive: true, mode: 0o700 })
  const stat = lstatSync(runtime)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700) {
    throw new Error('invalid_runtime')
  }
  store = await createStore(pool)
  server.listen(runtime + '/credentials.sock')
  await once(server, 'listening')
  server.on('error', fail)
  process.once('SIGINT', () => stop(0).catch(fail))
  process.once('SIGTERM', () => stop(0).catch(fail))
}

pool.on('error', () => console.error('credentials database connection lost'))
process.on('uncaughtException', fail)
process.on('unhandledRejection', fail)
start().catch(fail)
