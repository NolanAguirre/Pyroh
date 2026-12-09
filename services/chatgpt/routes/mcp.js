import { route } from '../lib/errors.js'
import { fetchTool, web } from '../lib/web.js'
import { referenceTool, readReference } from '../lib/referenceTool.js'

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26']
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const validId = value => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))

const mcp = (sessions, store) => route(async (request, response) => {
  // Keep the service's session-cookie authentication and host/origin guard.
  const account = await sessions.selected(request)
  if (request.method !== 'POST') return response.set('Allow', 'POST').status(405).end()
  const message = request.body
  const error = (code, text, status = 200) => response.status(status).json({
    jsonrpc: '2.0',
    id: validId(message?.id) ? message.id : null,
    error: { code, message: text }
  })
  const version = request.get('MCP-Protocol-Version') || '2025-03-26'
  if (!VERSIONS.includes(version)) return error(-32600, 'Unsupported MCP protocol version', 400)
  const accept = request.get('Accept') || ''
  if (!accept.includes('application/json') || !accept.includes('text/event-stream')) return error(-32600, 'Accept must include application/json and text/event-stream', 406)
  if (!object(message) || message.jsonrpc !== '2.0' || (Object.hasOwn(message, 'id') && !validId(message.id))) return error(-32600, 'Invalid JSON-RPC request', 400)
  // This stateless server sends no requests and accepts client responses without retaining them.
  if (!Object.hasOwn(message, 'method')) {
    if (validId(message.id) && (Object.hasOwn(message, 'result') !== Object.hasOwn(message, 'error'))) return response.status(202).end()
    return error(-32600, 'Invalid JSON-RPC response', 400)
  }
  if (typeof message.method !== 'string' || (message.params !== undefined && !object(message.params))) return error(-32600, 'Invalid JSON-RPC request', 400)
  if (!Object.hasOwn(message, 'id')) return response.status(202).end()
  const reply = result => response.json({ jsonrpc: '2.0', id: message.id, result })
  const params = message.params || {}
  if (message.method === 'initialize') {
    if (typeof params.protocolVersion !== 'string' || !object(params.capabilities) || !object(params.clientInfo) || typeof params.clientInfo.name !== 'string' || typeof params.clientInfo.version !== 'string') return error(-32602, 'Invalid initialization parameters')
    return reply({
      protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'harness-chatgpt', version: '1.0.0' }
    })
  }
  if (message.method === 'ping') return reply({})
  if (message.method === 'tools/list') {
    if (params.cursor !== undefined) return error(-32602, 'Invalid cursor: this server returns all tools in one page')
    return reply({ tools: [fetchTool, referenceTool] })
  }
  if (message.method !== 'tools/call') return error(-32601, 'Method not found')
  if (![fetchTool.name, referenceTool.name].includes(params.name)) return error(-32602, 'Unknown tool')
  if (params.arguments !== undefined && !object(params.arguments)) return error(-32602, 'Tool arguments must be an object')
  const result = params.name === referenceTool.name
    ? await readReference(store, account.id, params.arguments || {})
    : await web.execute(params.name, params.arguments || {})
  return reply({
    isError: !result.ok,
    content: [{ type: 'text', text: JSON.stringify(result) }],
    structuredContent: result
  })
})

export default mcp
