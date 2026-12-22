const delegation = require('../harness/delegation')
const vision = require('../store/visionStore')
const workspaceStore = require('../store/workspaceStore')
const config = require('../config')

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
      if (['create', 'edit', 'upload_attachment'].includes(operation) && !current.writable) {
        throw Object.assign(new Error('Vision edits require a writable agent session'), { status: 403 })
      }
      return operations.get(operation)(current.workspaceId, args)
    })
    return res.json(result)
  } catch (err) { next(err) }
}
