const delegation = require('../harness/delegation')
const agentOperations = require('../harness/agentOperations')
const { validateRequest } = require('../harness/operationValidation')

module.exports = async (req, res, next) => {
  try {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') || '')?.[1]
    const context = delegation.authenticate(token)
    const { operation, arguments: args } = validateRequest(req.body)
    const result = await agentOperations.callOperation(context, operation, args)
    return res.json(result)
  } catch (err) { next(err) }
}
