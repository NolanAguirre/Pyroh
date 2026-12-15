const express = require('express')
const { tools, callTool } = require('../mcpTools')

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const instructions = 'Use relative paths. Choose a workspace ID or a named root. Omit both to use the configured base directory. Symlinks may lead outside the selected directory. Deleting a directory recursively deletes its contents.'
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const rpcError = (res, status, id, code, message) => res.status(status).json({
  jsonrpc: '2.0', id, error: { code, message }
})

const localOrigin = (origin, port) => {
  try {
    const url = new URL(origin)
    return url.origin === origin && ['http:', 'https:'].includes(url.protocol) &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      Number(url.port || (url.protocol === 'https:' ? 443 : 80)) === Number(port)
  } catch {
    return false
  }
}

const prepare = config => (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  const origin = req.get('origin')
  if (origin !== undefined && !localOrigin(origin, config.port)) return rpcError(res, 403, null, -32000, 'Origin is not allowed')
  if (req.method !== 'POST') {
    res.set('Allow', 'POST')
    return rpcError(res, 405, null, -32000, 'Only stateless POST is supported. No SSE stream or session is available.')
  }
  const version = req.get('mcp-protocol-version')
  if (version && !versions.includes(version)) return rpcError(res, 400, null, -32000, 'Unsupported MCP protocol version')
  if (!req.is('application/json')) return rpcError(res, 415, null, -32000, 'Send uncompressed application/json')
  if (!req.accepts('application/json')) return rpcError(res, 406, null, -32000, 'Accept must allow application/json')
  return next()
}

const handle = async (req, res) => {
  const message = req.body
  const hasId = isObject(message) && Object.hasOwn(message, 'id')
  const validId = hasId && (typeof message.id === 'string' || Number.isSafeInteger(message.id))
  const id = validId ? message.id : null
  if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' || !message.method ||
    (hasId && !validId) || (message.params !== undefined && !isObject(message.params)) ||
    Object.keys(message).some(key => !['jsonrpc', 'id', 'method', 'params'].includes(key))) {
    return rpcError(res, 400, id, -32600, 'Invalid JSON-RPC request. Send one object with jsonrpc="2.0", method, optional object params and a string or integer id.')
  }
  if (!hasId) return res.status(202).end()

  const { method, params = {} } = message
  const result = value => res.json({ jsonrpc: '2.0', id, result: value })
  const invalidParams = reason => rpcError(res, 200, id, -32602, reason)
  if (method === 'initialize') {
    if (typeof params.protocolVersion !== 'string' || !isObject(params.capabilities) ||
      !isObject(params.clientInfo) || typeof params.clientInfo.name !== 'string' || typeof params.clientInfo.version !== 'string') {
      return invalidParams('initialize requires protocolVersion, capabilities and clientInfo with name and version')
    }
    return result({
      protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'editor', version: '1.0.0' },
      instructions
    })
  }
  if (method === 'ping') return result({})
  if (method === 'tools/list') {
    if (params.cursor !== undefined) return invalidParams('All tools fit on one page. Omit cursor.')
    return result({ tools })
  }
  if (method !== 'tools/call') return rpcError(res, 200, id, -32601, 'Method not found')
  const { name, arguments: args = {} } = params
  if (typeof name !== 'string' || !tools.some(tool => tool.name === name)) return invalidParams('Unknown tool name')
  if (!isObject(args)) return invalidParams('Tool arguments must be an object')
  return result(await callTool(name, args))
}

const parseError = (error, req, res, next) => {
  if (res.headersSent) return next(error)
  if (error.type === 'entity.too.large') return rpcError(res, 413, null, -32000, 'Request body exceeds 24 MiB')
  if (error.status === 415) return rpcError(res, 415, null, -32000, 'Send uncompressed application/json')
  if (error.status === 400) return rpcError(res, 400, null, -32700, 'Parse error: send valid JSON')
  return rpcError(res, 500, null, -32603, 'Internal error')
}

const createMcp = config => [
  prepare(config),
  express.json({ limit: '24mb', inflate: false, strict: false }),
  handle,
  parseError
]

module.exports = createMcp
