const config = require('./config')
const registry = require('../../harness/src/registry')
const { invalid } = require('../../harness/src/registry/mcpValidation')
const sessions = require('../../harness/src/store/sessionStore')
const delegation = require('../../harness/src/harness/delegation')
const pluginRuntime = require('../../harness/src/harness/pluginRuntime')
const { validateArguments } = require('./arguments')
const { withActiveTurn } = require('./agentTurn')

const eligible = (context, session) => {
  if (!context.delegationAllowed || context.toolScope || context.epicPreparation ||
      !session?.workspaceId || session.childKind === 'workflow' || session.epicBlockerCouncil ||
      session.councilMember || !delegation.canSelectWorkspace(session) ||
      delegation.isEpicTicket(session) || delegation.providerRestriction(session)) return false
  const root = session.rootSessionId
  return !root || root === session.id || !sessions.loadSession(root, config.writeDir)?.councilMember
}

const registrations = (context, session, handlers) => {
  if (!eligible(context, session)) return []
  const workspace = registry.sessionWorkspace(session)
  if (!workspace || workspace.deleted) return []
  const tools = registry.agentToolsFor(workspace, session.provider)
  return tools.filter(({ name }) => name !== 'authenticate' && !Object.hasOwn(handlers, name))
}

const discover = (context, session, handlers) => registrations(context, session, handlers)
  .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))

const invoke = (context, name, args, authenticate, handlers, requestSignal) => {
  const { sessionId, runId } = context
  const session = sessions.loadSession(sessionId, config.writeDir)
  const tool = registrations(context, session, handlers).find(item => item.name === name)
  if (!tool) throw invalid('Unknown or unavailable agent operation')
  validateArguments(tool.inputSchema, args)
  const { workspaceId, provider } = session
  const assertActive = () => {
    const current = authenticate()
    const source = sessions.loadSession(sessionId, config.writeDir)
    if (current.sessionId !== sessionId || current.runId !== runId ||
        source?.workspaceId !== workspaceId || source.provider !== provider || !eligible(current, source)) {
      throw invalid('Agent tool source changed', 403)
    }
  }
  return withActiveTurn(context, assertActive, async signal => {
    const result = await pluginRuntime.invokeInWorkspace(workspaceId, tool.mode, tool.operation, {
      sourceSessionId: sessionId, sourceRunId: runId, args, signal,
    }, { provider, saved: tool.saved })
    signal.throwIfAborted()
    assertActive()
    return result
  }, requestSignal)
}

module.exports = { discover, invoke }
