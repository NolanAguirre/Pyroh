const config = require('../config')
const registry = require('../registry')

const availableFor = (context = {}) => Boolean(config.harnessMcpUrl && context.workspaceId
  && !context.internalRole && !context.textOnly && !context.tokenOnly
  && (context.baseMode || registry.turnMode(context.mode)?.base || context.mode) === 'agent')

module.exports = { availableFor }
