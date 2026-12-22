import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { claudeError } from './claude-process.js'

export const createClaudeBridge = async ({ tools, execute, signal, callLimit = 32 }) => {
  const token = randomBytes(32).toString('hex')
  const authorization = Buffer.from(`Bearer ${token}`)
  const catalog = new Map(tools.map(tool => [tool.name, tool]))
  const sockets = new Set()
  const pending = new Map()
  let closed = false
  let calls = 0
  let requests = 0
  let port
  let queue = Promise.resolve()
  const respond = (response, status, body) => {
    if (response.destroyed || response.writableEnded) return
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    response.end(body === undefined ? undefined : JSON.stringify(body))
  }
  const handle = async (request, response) => {
    const supplied = Buffer.from(String(request.headers.authorization || ''))
    if (closed || supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization)) {
      respond(response, 401, { error: 'Unauthorized' })
      return
    }
    if (request.headers.host !== `127.0.0.1:${port}` || request.headers.origin || request.url !== '/mcp') {
      respond(response, 403, { error: 'Forbidden' })
      return
    }
    if (request.method !== 'POST') {
      respond(response, 405, { error: 'Method not allowed' })
      return
    }
    if (requests >= 16 || signal?.aborted) {
      respond(response, 503, { error: 'Unavailable' })
      return
    }
    requests += 1
    try {
      const chunks = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > 4 * 1024 * 1024) {
          respond(response, 413, { error: 'Request too large' })
          request.destroy()
          return
        }
        chunks.push(chunk)
      }
      let message
      try {
        message = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        respond(response, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } })
        return
      }
      if (!message || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
        respond(response, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } })
        return
      }
      const id = message.id
      if (id === undefined) {
        if (message.method === 'notifications/cancelled') pending.get(message.params?.requestId)?.abort()
        respond(response, 202)
        return
      }
      if (!(typeof id === 'string' || typeof id === 'number') || String(id).length > 256) {
        respond(response, 400, { error: 'Invalid request ID' })
        return
      }
      const reply = result => respond(response, 200, { jsonrpc: '2.0', id, result })
      const reject = (code, message) => respond(response, 200, { jsonrpc: '2.0', id, error: { code, message } })
      if (message.method === 'initialize') {
        const supported = ['2024-11-05', '2025-03-26', '2025-06-18']
        const requested = message.params?.protocolVersion
        reply({ protocolVersion: supported.includes(requested) ? requested : '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'chat-scoped-tools', version: '1.0.0' } })
        return
      }
      if (message.method === 'ping') {
        reply({})
        return
      }
      if (message.method === 'tools/list') {
        reply({ tools: [...catalog.values()] })
        return
      }
      if (message.method !== 'tools/call') {
        reject(-32601, 'Method not available')
        return
      }
      const name = message.params?.name
      const args = message.params?.arguments ?? {}
      if (!catalog.has(name) || !args || typeof args !== 'object' || Array.isArray(args)) {
        reject(-32602, 'Tool or arguments not allowed')
        return
      }
      if (pending.has(id)) {
        reject(-32600, 'Duplicate request ID')
        return
      }
      if (calls >= callLimit) {
        reply({ isError: true, content: [{ type: 'text', text: 'Tool call limit reached' }] })
        return
      }
      if (closed || response.destroyed || signal?.aborted) return
      calls += 1
      const controller = new AbortController()
      const callSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
      const cancel = () => controller.abort()
      pending.set(id, controller)
      response.once('close', cancel)
      const task = queue.then(async () => {
        if (closed || callSignal.aborted) throw claudeError('Claude request cancelled', 'aborted', 499)
        return execute(name, args, callSignal)
      })
      queue = task.catch(() => {})
      try {
        const result = await task
        const workspace = result?.workspaceMcp
        const text = workspace ? workspace.text : typeof result === 'string' ? result : JSON.stringify(result)
        if (name !== 'read_chat' && Buffer.byteLength(text || '') > 4 * 1024 * 1024) {
          reply({ isError: true, content: [{ type: 'text', text: 'Tool result exceeds 4 MiB' }] })
          return
        }
        const content = []
        if (text || !workspace?.images.length) content.push({ type: 'text', text: text ?? 'null' })
        for (const { mimeType, data } of workspace?.images ?? []) content.push({ type: 'image', mimeType, data })
        reply({ ...(result?.ok === false ? { isError: true } : {}), content })
      } catch {
        reply({ isError: true, content: [{ type: 'text', text: 'Scoped tool execution failed' }] })
      } finally {
        response.off('close', cancel)
        pending.delete(id)
      }
    } finally {
      requests -= 1
    }
  }
  const server = createServer((request, response) => {
    handle(request, response).catch(() => respond(response, 500, { error: 'Request failed' }))
  })
  // Limit incoming request bodies only. Tool execution uses the turn deadline.
  server.requestTimeout = 15000
  server.timeout = 0
  server.headersTimeout = 10000
  server.keepAliveTimeout = 1000
  server.maxHeadersCount = 32
  server.maxConnections = 16
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.on('clientError', (_error, socket) => socket.destroy())
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      port = server.address().port
      resolve()
    })
  })
  const cancelPending = () => {
    closed = true
    for (const controller of pending.values()) controller.abort()
    for (const socket of sockets) socket.destroy()
  }
  server.on('error', cancelPending)
  const close = async () => {
    cancelPending()
    await new Promise(resolve => server.close(resolve))
    await queue
  }
  return {
    config: { mcpServers: { app: { type: 'http', url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: `Bearer ${token}` } } } },
    allowedTools: [...catalog.keys()].map(name => `mcp__app__${name}`),
    close
  }
}
