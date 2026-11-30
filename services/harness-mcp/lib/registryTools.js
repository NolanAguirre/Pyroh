const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const tools = [
  { name: 'mcp_list', description: 'List registered HTTP MCP services and aliases in this session workspace, including effective settings. Does not connect to services.', inputSchema: schema({}) },
  { name: 'mcp_include', description: 'Include a registered MCP service by canonical ID or alias for this session, starting with a queued continuation. Tools cannot be added during the current turn. End this turn after requesting inclusion; the queued continuation reloads the provider with the service. Disabled, removed, or changed registrations are rechecked at activation, and current settings and permissions apply on later turns. Does not change always-include settings.',
    inputSchema: schema({ service: { type: 'string', minLength: 1, maxLength: 200 },
      prompt: { type: 'string', minLength: 1, maxLength: 16000, description: 'Concrete work to continue after the service activates.' } }, ['service', 'prompt']) },
]

module.exports = { tools }
