const delegation = require('./delegation')
const terminalPreparation = require('./terminalPreparation')
const { tools } = require('./delegationTools')
const config = require('../config')
const store = require('../store/sessionStore')
const { getUiSettings } = require('../store/uiSettings')

const availableTools = (context) => {
  if (context.delegationAllowed === false) return []
  const session = store.loadSession(context.sessionId, config.writeDir)
  const { maxSubagentDepth } = getUiSettings(config.writeDir)
  const depth = session?.depth ?? 0
  return tools.filter(tool => tool.name !== 'spawn' || delegation.canSpawn(session))
    .map(tool => tool.name === 'spawn'
      ? { ...tool, description: `${tool.description} Your depth is ${depth}; the current maximum is ${maxSubagentDepth}.` }
      : tool)
}

const handlers = {
  terminal_prepare: (context, args) => terminalPreparation.prepare(context, args),
  spawn: (context, args) => delegation.spawn(context, args),
  status: (context, args) => delegation.status(context, args),
  wait: (context, args) => delegation.wait(context, args),
  stop: (context, args) => delegation.stop(context, args),
}

module.exports = { tools, handlers, availableTools, structuredTools: ['terminal_prepare'] }
