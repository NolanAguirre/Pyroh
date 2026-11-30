const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
const WORKSPACE_CREATE = {
  name: 'workspace_create',
  description: 'Create a Harness workspace with an explicit name and cwd under the home directory. Set createDirectory only when directory provisioning is authorized. Existing directories and files are never overwritten. Use one stable retryKey for this operation and reuse it with identical arguments after errors or lost responses, including on later turns in the same source workspace.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 200 },
      cwd: { type: 'string', minLength: 1, maxLength: 4096, description: 'Explicit directory path. Relative paths resolve against the configured Harness work base.' },
      createDirectory: { type: 'boolean', default: false, description: 'Create missing directories without overwriting existing entries.' },
      retryKey: { type: 'string', minLength: 1, maxLength: 200 },
    },
    required: ['name', 'cwd', 'retryKey'],
    additionalProperties: false,
  },
}

const createMcp = backend => {
  const handleMessage = async (message, token) => {
    const error = (code, text) => ({ jsonrpc: '2.0', id: message?.id ?? null, error: { code, message: text } })
    if (!message || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string'
      || (message.id !== undefined && message.id !== null && !['string', 'number'].includes(typeof message.id))) {
      return error(-32600, 'Invalid request')
    }
    if (message.id == null) return null
    const reply = result => ({ jsonrpc: '2.0', id: message.id, result })
    if (message.method === 'initialize') return reply({
      protocolVersion: VERSIONS.includes(message.params?.protocolVersion) ? message.params.protocolVersion : VERSIONS[0],
      capabilities: { tools: {} }, serverInfo: { name: 'harness-mcp', version: '1.0.0' },
    })
    if (message.method === 'ping') return reply({})
    if (message.method === 'tools/list') return reply({ tools: [WORKSPACE_CREATE] })
    if (message.method !== 'tools/call') return error(-32601, 'Method not found')
    if (message.params?.name !== WORKSPACE_CREATE.name) return error(-32602, 'Unknown tool')
    try {
      const workspace = await backend.request(token, 'workspace_create', message.params.arguments)
      return reply({ content: [{ type: 'text', text: JSON.stringify(workspace) }], structuredContent: workspace })
    } catch (err) {
      return reply({ isError: true, content: [{ type: 'text', text: err.message }] })
    }
  }
  return { handleMessage }
}

module.exports = { createMcp }
