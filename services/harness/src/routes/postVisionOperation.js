const delegation = require('../harness/delegation')
const vision = require('../store/visionStore')

const operations = new Set(['discover', 'read', 'create', 'edit'])
const invalid = message => Object.assign(new Error(message), { status: 400 })

module.exports = (req, res, next) => {
  try {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') || '')?.[1]
    const context = delegation.authenticateVision(token)
    const body = req.body
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Request must be an object')
    for (const key of Object.keys(body)) {
      if (!['operation', 'arguments'].includes(key)) throw invalid(`Unknown request field: ${key}`)
    }
    const { operation, arguments: args = {} } = body
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalid('Arguments must be an object')
    if (operation === 'authenticate' || operation === 'discover') {
      if (Object.keys(args).length) throw invalid('This operation accepts no arguments')
    }
    if (operation === 'authenticate') return res.json({ writable: context.writable })
    if (!operations.has(operation)) throw invalid('Unknown Vision operation')
    const result = delegation.withDeliveryLock(context.sessionId, () => {
      // Recheck after the cancellation lock and resolve the workspace from the session.
      const current = delegation.authenticateVision(token)
      if (['create', 'edit'].includes(operation) && !current.writable) {
        throw Object.assign(new Error('Vision edits require a writable agent session'), { status: 403 })
      }
      return vision[operation](current.workspaceId, args)
    })
    return res.json(result)
  } catch (err) { next(err) }
}
