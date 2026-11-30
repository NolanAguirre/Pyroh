const config = require('../config')
const delegation = require('../harness/delegation')
const { createWorkspaceWithRetry } = require('../store/workspaceStore')

module.exports = (req, res, next) => {
  try {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') || '')?.[1]
    const context = delegation.authenticateWorkspace(token)
    const { operation, arguments: args } = req.body || {}
    if (operation === 'authenticate') return res.json({ ok: true })
    if (operation !== 'workspace_create') return res.status(400).json({ error: 'Unknown workspace operation' })
    try {
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Arguments must be an object')
      for (const key of Object.keys(args)) {
        if (!['name', 'cwd', 'createDirectory', 'retryKey'].includes(key)) throw new Error(`Unknown argument: ${key}`)
      }
      for (const [key, limit] of [['name', 200], ['cwd', 4096], ['retryKey', 200]]) {
        if (key === 'cwd' && !Object.hasOwn(args, key)) continue
        if (!Object.hasOwn(args, key)) throw new Error(`${key} is required`)
        if (typeof args[key] !== 'string' || !args[key].length || args[key].length > limit) throw new Error(`Invalid ${key}`)
        if (!args[key].trim() || args[key].includes('\0')) throw new Error(`Invalid ${key}`)
      }
      if (args.createDirectory !== undefined && typeof args.createDirectory !== 'boolean') throw new Error('Invalid createDirectory')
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
