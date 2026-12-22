const delegation = require('../../harness/src/harness/delegation')
const { fields } = require('../../harness/src/registry/mcpValidation')
const { diagramOperation } = require('../../harness/src/harness/diagramOperations')

const createDiagramOperations = () => {
  const callOperation = (token, operation, args = {}) => {
    const context = delegation.diagrams.authenticate(token)
    if (operation === 'authenticate') {
      fields(args, [], 'argument')
      return { writable: context.writable }
    }
    return delegation.withDeliveryLock(context.sessionId, () =>
      diagramOperation(delegation.diagrams.authenticate(token), operation, args))
  }

  return { callOperation }
}

module.exports = createDiagramOperations()
