const config = require('../config')
const sessionStore = require('../store/sessionStore')
const queue = require('../store/queuedMessageStore')
const registry = require('../registry')
const mcp = require('../registry/mcp')
const { invalid } = require('../registry/mcpValidation')

const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const tools = [
  { name: 'mcp_list', description: 'List registered HTTP MCP services and aliases in this session workspace, including effective settings. Does not connect to services.', inputSchema: schema({}) },
  { name: 'mcp_include', description: 'Include a registered MCP service by canonical ID or alias for this session, starting with a queued continuation. Tools cannot be added during the current turn. End this turn after requesting inclusion; the queued continuation reloads the provider with the service. Disabled, removed, or changed registrations are rechecked at activation, and current settings and permissions apply on later turns. Does not change always-include settings.',
    inputSchema: schema({ service: { type: 'string', minLength: 1, maxLength: 200 },
      prompt: { type: 'string', minLength: 1, maxLength: 16000, description: 'Concrete work to continue after the service activates.' } }, ['service', 'prompt']) },
]
const loadSession = context => {
  const session = sessionStore.loadSession(context.sessionId, config.writeDir)
  if (!session || session.internalRole || session.childKind === 'workflow') throw invalid('MCP registry tools are unavailable for this session', 403)
  return session
}
const availableTools = context => {
  const session = context?.sessionId ? sessionStore.loadSession(context.sessionId, config.writeDir) : null
  return session && !session.internalRole && session.childKind !== 'workflow' ? tools : []
}
const handlers = {
  mcp_list: context => {
    const session = loadSession(context)
    const resolved = mcp.resolve(registry.sessionWorkspace(session))
    return { activation: 'queued-continuation', services: resolved.services.map(({ id, name, label, description, scope, source, effective, available, requirements, locked }) =>
      ({ id, name, label, description, scope, source, effective, available, requirements, includable: !locked && available && effective.enabled })) }
  },
  mcp_include: (context, args) => require('./delegation').withDeliveryLock(context.sessionId, () => {
    const session = loadSession(context)
    if (!require('./delegation').parentActive(context.sessionId, context.runId)) throw invalid('The requesting run is no longer active', 409)
    const resolved = mcp.resolve(registry.sessionWorkspace(session))
    const entry = mcp.lookup(resolved, args.service)
    if (entry.locked) throw invalid(`${entry.id} is managed by Harness and cannot be requested manually`)
    if (!entry.effective.enabled || !entry.available || (entry.id === 'harness:dev-ids' && !session.workspaceId)) throw invalid(`${entry.id} is disabled or its prerequisites are missing`, 403)
    // Repeated tool calls after a lost response reuse the durable queued receipt.
    const existing = queue.read(session.id).messages.find(message => message.mcpRequest?.runId === context.runId
      && message.mcpRequest.serviceId === entry.id && message.mcpRequest.prompt === args.prompt)
    const message = existing || require('./queuedMessages').enqueue(session.id, {
      prompt: args.prompt,
      promptProvenance: { messageType: 'agent', sections: [{ kind: 'context', label: 'MCP continuation', text: args.prompt }] },
    }, { mcpRequest: { runId: context.runId, serviceId: entry.id, prompt: args.prompt },
      mcpIncludes: [{ id: entry.id, selectionVersion: entry.selectionVersion }] })
    return { serviceId: entry.id, alias: args.service, status: 'queued', activeNow: false,
      activation: 'queued-continuation', messageId: message.id,
      instruction: 'End this turn. The queued continuation will activate the service for this session, subject to current settings and permissions on every turn. Do not poll or call the service in this turn.' }
  }),
}

module.exports = { tools, availableTools, handlers, structuredTools: ['mcp_list', 'mcp_include'] }
