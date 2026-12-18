const http = require('node:http')
const { Pool } = require('pg')
const createApi = require('./lib/api')
const isLocalRequest = require('./lib/local-request')
const createGraphqlRoute = require('./routes/graphql')
const createGraphiqlRoute = require('./routes/graphiql')
const createLocalStorage = require('./lib/local-storage')
const createPresignedUrlRoute = require('./routes/presigned-url')
const createLocalUploadRoute = require('./routes/local-upload')
const createAttachmentCompleteRoute = require('./routes/attachment-complete')
const createAttachmentsRoute = require('./routes/attachments')
const createLocalFileRoute = require('./routes/local-file')
const createIntegrations = require('./lib/integrations')

const DATABASE_URL = process.env.DATABASE_URL
const PORT = Number(process.env.PORT || 6011)

const start = async () => {
  if (!DATABASE_URL) throw new Error('Set DATABASE_URL in services/kanban/env-dir first.')
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('PORT must be between 1 and 65535.')

  const pool = new Pool({ connectionString: DATABASE_URL })
  const api = createApi(pool)
  const storage = createLocalStorage(pool)
  const integrations = createIntegrations(pool, { connectionString: DATABASE_URL })
  const routes = [
    createGraphqlRoute(api), createGraphiqlRoute(api), createPresignedUrlRoute(storage),
    createLocalUploadRoute(storage), createAttachmentCompleteRoute(storage),
    createAttachmentsRoute(storage), createLocalFileRoute(storage),
  ]
  await api.prepare()
  await storage.prepare()
  await integrations.start()

  const server = http.createServer((request, response) => {
    // Allow local clients and same-origin requests through the harness proxy.
    if (!isLocalRequest(request)) {
      response.writeHead(403).end('Local requests only')
      return
    }

    const pathname = (request.url || '').split('?')[0]
    const route = routes.find((candidate) => candidate.path === pathname)
    if (!route) {
      response.writeHead(404).end('Not found')
      return
    }
    route.handle(request, response)
  })

  let stopping = false
  const stop = async (exitCode = 0) => {
    if (stopping) return
    stopping = true
    storage.stop()
    const closed = new Promise((resolve) => server.close(resolve))
    server.closeAllConnections()
    // Hung custom handlers are terminated by the existing shutdown deadline.
    // Their unacknowledged events replay after restart.
    const deadline = setTimeout(() => process.exit(1), 8000)
    deadline.unref()
    try {
      await integrations.stop()
      await closed
      await pool.end()
      clearTimeout(deadline)
      process.exit(exitCode)
    } catch (error) {
      console.error(error.message)
      process.exit(1)
    }
  }

  server.on('error', (error) => {
    console.error(error.message)
    stop(1)
  })
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Kanban API: http://127.0.0.1:${PORT}/graphql`)
    console.log(`GraphiQL: http://127.0.0.1:${PORT}/graphiql`)
  })

  process.on('SIGINT', () => stop())
  process.on('SIGTERM', () => stop())
  return server
}

if (require.main === module) {
  start().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}

module.exports = { start }
