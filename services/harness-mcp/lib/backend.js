const delegation = require('../../harness/src/harness/delegation')
const agentOperations = require('./agentOperations')
const workspaceOperations = require('./workspaceOperations')
const diagramOperations = require('./diagramOperations')
const visionOperations = require('./visionOperations')

const createBackend = requestSignal => {
  const request = async (token, scope, operation, args = {}) => {
    if (scope === 'agent') {
      const authenticate = () => delegation.authenticate(token)
      return agentOperations.callOperation(authenticate(), operation, args, authenticate, requestSignal)
    }
    if (scope === 'workspace') return workspaceOperations.callOperation(token, operation, args)
    if (scope === 'diagrams') return diagramOperations.callOperation(token, operation, args)
    if (scope === 'vision') return visionOperations.callOperation(token, operation, args)
    throw new Error('Invalid operation scope')
  }
  return { request }
}

module.exports = { createBackend }
