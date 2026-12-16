import { adminActions } from '../client/protocol.js'

export const admin = path => {
  const action = path.slice('/v1/admin/'.length)
  if (!adminActions.includes(action)) return
  const method = action === 'metadata' ? 'read' : action
  return {
    kind: 'admin',
    action,
    handle: (store, proof, binding, secret) => store[method](proof, binding, secret)
  }
}
