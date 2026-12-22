const { availableTools, callTool } = require('./tools')

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
const invalidMessage = (message, scope) => !message || Array.isArray(message)
  || message.jsonrpc !== '2.0' || typeof message.method !== 'string'
  || (['workspace', 'vision', 'diagrams'].includes(scope) && message.id !== undefined && message.id !== null && !['string', 'number'].includes(typeof message.id))

const createMcp = backend => {
  const handleMessage = async (message, token, scope, context) => {
    const error = (code, text) => ({ jsonrpc: '2.0', id: message?.id ?? null, error: { code, message: text } })
    if (invalidMessage(message, scope)) return error(-32600, 'Invalid request')
    if (message.id == null) return null
    const reply = result => ({ jsonrpc: '2.0', id: message.id, result })
    if (message.method === 'initialize') return reply({
      protocolVersion: VERSIONS.includes(message.params?.protocolVersion) ? message.params.protocolVersion : VERSIONS[0],
      capabilities: { tools: {} }, serverInfo: { name: ['vision', 'diagrams'].includes(scope) ? scope : scope === 'agent' ? 'harness-agents' : 'harness-mcp', version: '1.0.0' },
    })
    if (message.method === 'ping') return reply({})
    if (message.method === 'tools/list') return reply({ tools: availableTools(scope, context) })
    if (message.method !== 'tools/call') return error(-32601, 'Method not found')
    if (scope === 'workspace' && message.params?.name !== 'workspace_create') return error(-32602, 'Unknown tool')
    try {
      const { name, arguments: args = {} } = message.params || {}
      return reply(await callTool(backend, token, scope, context, name, args))
    } catch (err) {
      return reply({ isError: true, content: [{ type: 'text', text: err.message }] })
    }
  }
  return { handleMessage }
}

module.exports = { createMcp, invalidMessage }
