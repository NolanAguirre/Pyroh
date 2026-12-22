const config = require('./config')
const delegation = require('../../harness/src/harness/delegation')
const vision = require('../../harness/src/store/visionStore')
const workspaceStore = require('../../harness/src/store/workspaceStore')

const invalid = message => Object.assign(new Error(message), { status: 400 })

const createVisionOperations = () => {
  const operations = new Map([
    ['discover', vision.discover],
    ['read', vision.read],
    ['create', vision.create],
    ['edit', vision.edit],
    ['list_attachments', vision.listAttachments],
    ['read_attachment', vision.readAttachment],
    ['upload_attachment', (workspaceId, args) => {
      const cwd = Object.hasOwn(args, 'path') ? workspaceStore.loadWorkspace(workspaceId, config.writeDir)?.cwd : undefined
      return vision.uploadAttachment(workspaceId, args, cwd)
    }],
  ])

  const callOperation = (token, operation, args = {}) => {
    const context = delegation.authenticateVision(token)
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalid('Arguments must be an object')
    if ((operation === 'authenticate' || operation === 'discover') && Object.keys(args).length) {
      throw invalid('This operation accepts no arguments')
    }
    if (operation === 'authenticate') return { writable: context.writable }
    if (!operations.has(operation)) throw invalid('Unknown Vision operation')
    return delegation.withDeliveryLock(context.sessionId, () => {
      // Recheck after the cancellation lock and resolve the workspace from the session.
      const current = delegation.authenticateVision(token)
      if (['create', 'edit', 'upload_attachment'].includes(operation) && !current.writable) {
        throw Object.assign(new Error('Vision edits require a writable agent session'), { status: 403 })
      }
      const result = operations.get(operation)(current.workspaceId, args)
      if (operation === 'read_attachment' && result.format === 'image') {
        delegation.recordVisionImage(current, result.attachment)
      }
      return result
    })
  }

  return { callOperation }
}

module.exports = createVisionOperations()
