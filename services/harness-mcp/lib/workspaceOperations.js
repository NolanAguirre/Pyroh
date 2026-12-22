const config = require('./config')
const delegation = require('../../harness/src/harness/delegation')
const { createWorkspaceWithRetry } = require('../../harness/src/store/workspaceStore')

const invalid = message => Object.assign(new Error(message), { status: 400 })

const createWorkspaceOperations = () => {
  const validateArgs = args => {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalid('Arguments must be an object')
    for (const key of Object.keys(args)) {
      if (!['name', 'cwd', 'createDirectory', 'retryKey'].includes(key)) throw invalid(`Unknown argument: ${key}`)
    }
    for (const [key, limit] of [['name', 200], ['cwd', 4096], ['retryKey', 200]]) {
      if (key === 'cwd' && !Object.hasOwn(args, key)) continue
      if (!Object.hasOwn(args, key)) throw invalid(`${key} is required`)
      if (typeof args[key] !== 'string' || !args[key].length || args[key].length > limit) throw invalid(`Invalid ${key}`)
      if (!args[key].trim() || args[key].includes('\0')) throw invalid(`Invalid ${key}`)
    }
    if (args.createDirectory !== undefined && typeof args.createDirectory !== 'boolean') throw invalid('Invalid createDirectory')
  }

  const callOperation = (token, operation, args = {}) => {
    const context = delegation.authenticateWorkspace(token)
    if (operation === 'authenticate') return { ok: true }
    if (operation !== 'workspace_create') throw invalid('Unknown workspace operation')
    validateArgs(args)
    // Stop and cancellation use this lock too. Recheck the credential after
    // acquisition so a waiting request cannot outlive its run authorization.
    return delegation.withDeliveryLock(context.sessionId, () => {
      const current = delegation.authenticateWorkspace(token)
      return createWorkspaceWithRetry(args, current.workspaceId, config.writeDir)
    })
  }

  return { callOperation }
}

module.exports = createWorkspaceOperations()
