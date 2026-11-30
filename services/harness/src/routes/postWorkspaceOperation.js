const config = require('../config')
const delegation = require('../harness/delegation')
const { createWorkspaceWithRetry } = require('../store/workspaceStore')
const { validateArguments } = require('../harness/mcpArguments')

const schema = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    cwd: { type: 'string', minLength: 1, maxLength: 4096 },
    createDirectory: { type: 'boolean' },
    retryKey: { type: 'string', minLength: 1, maxLength: 200 },
  },
  required: ['name', 'cwd', 'retryKey'],
  additionalProperties: false,
}

module.exports = (req, res, next) => {
  try {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') || '')?.[1]
    const context = delegation.authenticateWorkspace(token)
    const { operation, arguments: args } = req.body || {}
    if (operation === 'authenticate') return res.json({ ok: true })
    if (operation !== 'workspace_create') return res.status(400).json({ error: 'Unknown workspace operation' })
    try {
      validateArguments(schema, args)
      for (const key of ['name', 'cwd', 'retryKey']) {
        if (!args[key].trim() || args[key].includes('\0')) throw new Error(`Invalid ${key}`)
      }
    } catch (err) {
      return res.status(400).json({ error: err.message })
    }
    // Stop and cancellation use this lock too. Recheck the credential after
    // acquisition so a waiting request cannot outlive its run authorization.
    const workspace = delegation.withDeliveryLock(context.sessionId, () => {
      const current = delegation.authenticateWorkspace(token)
      return createWorkspaceWithRetry(args, current.workspaceId, config.writeDir)
    })
    return res.json(workspace)
  } catch (err) { next(err) }
}
