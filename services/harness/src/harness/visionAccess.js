const config = require('../config')
const registry = require('../registry')

const modeFor = context => context.baseMode ||
  registry.builtinMode(context.mode, context.workspace || registry.sessionWorkspace(context))?.base || context.mode
const availableFor = (context = {}) => Boolean(config.harnessMcpUrl && context.workspaceId
  && !context.internalRole && !context.textOnly && !context.tokenOnly
  && ['agent', 'plan', 'ask'].includes(modeFor(context)))
const writableFor = context => availableFor(context) && modeFor(context) === 'agent'
  && context.codex?.sandbox !== 'read-only' && context.claude?.permissionMode !== 'plan'

module.exports = { availableFor, writableFor }
