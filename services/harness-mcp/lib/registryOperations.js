const config = require('./config')
const sessionStore = require('../../harness/src/store/sessionStore')
const queue = require('../../harness/src/store/queuedMessageStore')
const registry = require('../../harness/src/registry')
const mcp = require('../../harness/src/registry/mcp')
const { invalid } = require('../../harness/src/registry/mcpValidation')
const delegation = require('../../harness/src/harness/delegation')
const queuedMessages = require('../../harness/src/harness/queuedMessages')

const createRegistryOperations = () => {
  const permitted = session => Boolean(session && !session.internalRole && session.childKind !== 'workflow')
  const loadSession = context => {
    const session = sessionStore.loadSession(context.sessionId, config.writeDir)
    if (!permitted(session)) throw invalid('MCP registry tools are unavailable for this session', 403)
    return session
  }
  const available = context => permitted(context?.sessionId
    ? sessionStore.loadSession(context.sessionId, config.writeDir) : null)

  const list = context => {
    const session = loadSession(context)
    const resolved = mcp.resolve(registry.sessionWorkspace(session))
    return { activation: 'queued-continuation', services: resolved.services.map(({ id, name, label, description, scope, source, effective, available: isAvailable, requirements, locked }) =>
      ({ id, name, label, description, scope, source, effective, available: isAvailable, requirements, includable: !locked && isAvailable && effective.enabled })) }
  }

  const include = (context, args) => delegation.withDeliveryLock(context.sessionId, () => {
    const session = loadSession(context)
    if (!delegation.parentActive(context.sessionId, context.runId)) throw invalid('The requesting run is no longer active', 409)
    const resolved = mcp.resolve(registry.sessionWorkspace(session))
    const entry = mcp.lookup(resolved, args.service)
    if (entry.locked) throw invalid(`${entry.id} is managed by Harness and cannot be requested manually`)
    if (!entry.effective.enabled || !entry.available || (entry.id === 'harness:dev-ids' && !session.workspaceId)) throw invalid(`${entry.id} is disabled or its prerequisites are missing`, 403)
    // Repeated requests after a lost response reuse the durable queued receipt.
    const existing = queue.read(session.id).messages.find(message => message.mcpRequest?.runId === context.runId
      && message.mcpRequest.serviceId === entry.id && message.mcpRequest.prompt === args.prompt)
    const message = existing || queuedMessages.enqueue(session.id, {
      prompt: args.prompt,
      promptProvenance: { messageType: 'agent', sections: [{ kind: 'context', label: 'MCP continuation', text: args.prompt }] },
    }, { mcpRequest: { runId: context.runId, serviceId: entry.id, prompt: args.prompt },
      mcpIncludes: [{ id: entry.id, selectionVersion: entry.selectionVersion }] })
    return { serviceId: entry.id, alias: args.service, status: 'queued', activeNow: false,
      activation: 'queued-continuation', messageId: message.id,
      instruction: 'End this turn. The queued continuation will activate the service for this session, subject to current settings and permissions on every turn. Do not poll or call the service in this turn.' }
  })

  return { available, list, include }
}

module.exports = createRegistryOperations()
