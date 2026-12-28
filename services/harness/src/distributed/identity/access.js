const fs = require('node:fs')
const crypto = require('node:crypto')
const paths = require('../../store/paths')
const { readJson } = require('../../store/jsonFile')
const { validateContract, contentDigest } = require('../contracts/protocol')
const { demand, hash, same, uuid } = require('./state')
const { workspaceIdentity } = require('./entities')

const CONTENT_ACTIONS = ['manifest', 'chunk', 'status', 'finalize', 'read', 'materialize']
const AUXILIARY_ACTIONS = ['replay', 'ownership_handoff', ...CONTENT_ACTIONS.map(action => `content_${action}`)]
const keysOnly = (value, keys) => demand(value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(key => keys.includes(key)), 'invalid_contract', 'Unknown configuration field')
const checkActions = (values, allowed) => demand(Array.isArray(values) && values.every(value => allowed.includes(value)) &&
  new Set(values).size === values.length, 'invalid_contract', 'Invalid permission list')
const activePeer = (state, peerId) => {
  uuid(peerId)
  const peer = state.peers.find(item => item.peerId === peerId)
  demand(peer && peer.enabled, 'untrusted_peer', 'Peer is not enrolled or has been revoked')
  return peer
}
const authenticate = (state, auth) => {
  const peer = activePeer(state, auth?.peerId)
  demand(typeof auth?.credential === 'string' && /^[0-9a-f]{64}$/.test(auth.credential), 'untrusted_peer', 'Invalid peer credential')
  const actual = Buffer.from(hash(auth.credential), 'hex')
  const expected = Buffer.from(peer.credentialHash, 'hex')
  demand(actual.length === expected.length && crypto.timingSafeEqual(actual, expected), 'untrusted_peer', 'Invalid peer credential')
  return peer
}
const localRoot = (localWorkspaceId, writeDir) => {
  demand(/^w_[a-zA-Z0-9_]+$/.test(localWorkspaceId), 'workspace_denied', 'Invalid workspace mapping')
  const workspace = readJson(paths.workspaceFile(localWorkspaceId, writeDir))
  demand(workspace && workspace.id === localWorkspaceId && typeof workspace.cwd === 'string', 'workspace_denied', 'Workspace is unavailable')
  try {
    const root = fs.realpathSync(workspace.cwd)
    demand(fs.statSync(root).isDirectory(), 'workspace_denied', 'Workspace root is not a directory')
    return root
  } catch {
    demand(false, 'workspace_denied', 'Workspace root is unavailable')
  }
}
const findMapping = (state, request, writeDir) => {
  uuid(request.peerId)
  uuid(request.remoteWorkspaceId)
  uuid(request.workspaceId)
  validateContract('alias', request.targetAlias)
  const mapping = state.mappings.find(item => item.peerId === request.peerId && item.remoteWorkspaceId === request.remoteWorkspaceId &&
    item.targetAlias === request.targetAlias)
  demand(mapping?.enabled, 'workspace_denied', 'Workspace is not exported to this peer')
  const identity = workspaceIdentity(state, mapping.localWorkspaceId)
  demand(identity.workspaceId === request.workspaceId, 'workspace_denied', 'Target UUID does not match the exported workspace')
  const allowed = AUXILIARY_ACTIONS.includes(request.action) ? mapping.actions : mapping.operations
  demand(allowed.includes(request.action), 'workspace_denied', 'Workspace action is not allowed')
  demand(localRoot(mapping.localWorkspaceId, writeDir) === mapping.allowedRoot, 'workspace_denied', 'Workspace root changed and must be explicitly remapped')
  return mapping
}
const contentGrant = (state, mapping, ref, action) => {
  validateContract('contentRef', ref)
  demand(CONTENT_ACTIONS.includes(action), 'workspace_denied', 'Content action is not allowed')
  demand(ref.sourcePeerId === state.peerId || ref.sourcePeerId === mapping.peerId, 'workspace_denied', 'Indirect content forwarding is not allowed')
  const recipientPeerId = ref.sourcePeerId === state.peerId ? mapping.peerId : state.peerId
  const grant = state.content.find(item => item.mappingId === mapping.id && item.ref.manifestId === ref.manifestId)
  demand(grant?.enabled && same(grant.ref, ref) && grant.recipientPeerId === recipientPeerId && grant.actions.includes(action),
    'workspace_denied', 'Content has no matching origin-authorized grant')
  demand(ref.visibility !== 'private' || mapping.allowPrivateContent, 'workspace_denied', 'Private content is not allowed')
  return grant
}
const commandReferences = command => {
  const refs = [command.syncBoundary?.manifest, command.payload.input, command.payload.answer,
    command.payload.result?.content, command.payload.result?.syncBoundary?.manifest].filter(Boolean)
  return refs.filter((ref, index) => refs.findIndex(other => same(ref, other)) === index)
}
const commandRequest = command => {
  validateContract('command', command)
  return {
    kind: 'command', requestId: command.id, digest: contentDigest(command), peerId: command.issuer.peerId,
    remoteWorkspaceId: command.issuer.workspaceId, workspaceId: command.target.workspaceId,
    targetPeerId: command.target.peerId, targetAlias: command.target.workspaceAlias, action: command.type,
    refs: commandReferences(command),
  }
}
const contentRequest = request => {
  keysOnly(request, ['id', 'remoteWorkspaceId', 'workspaceId', 'targetAlias', 'action', 'content'])
  uuid(request.id)
  validateContract('contentRef', request.content)
  demand(CONTENT_ACTIONS.includes(request.action), 'workspace_denied', 'Unknown content action')
  return { kind: 'content', requestId: request.id, digest: contentDigest(request),
    remoteWorkspaceId: request.remoteWorkspaceId, workspaceId: request.workspaceId,
    targetAlias: request.targetAlias, action: `content_${request.action}`, refs: [request.content] }
}
const authorizeScope = (state, request, writeDir) => {
  const peer = activePeer(state, request.peerId)
  demand(request.targetPeerId === state.peerId, 'workspace_denied', 'Request addresses another installation')
  const mapping = findMapping(state, request, writeDir)
  if (request.kind === 'command' && request.refs.length) {
    demand(mapping.actions.includes('content_materialize'), 'workspace_denied', 'Command content materialization is not allowed')
  }
  const grants = request.refs.map(ref => contentGrant(state, mapping, ref,
    request.kind === 'command' ? 'materialize' : request.action.slice('content_'.length)))
  return { peer, mapping, grants }
}
const audit = (state, type, { peerId = null, mappingId = null, ticketId = null, grantId = null } = {}) => {
  // Allowlist only: no payload, credential, error text, answer or source path.
  state.audit.push({ id: crypto.randomUUID(), at: Date.now(), type, peerId, mappingId, ticketId, grantId })
}
const invalidate = (state, predicate, reason) => {
  for (const ticket of state.tickets.filter(predicate)) {
    if (ticket.state === 'admitted') ticket.state = 'invalidated'
    else if (ticket.state === 'executing') ticket.state = ['content', 'ownership_handoff'].includes(ticket.request.kind) ? 'abort_required' : 'stop_required'
    else continue
    ticket.invalidatedAt = Date.now()
    ticket.reason = reason
    audit(state, 'authorization_invalidated', { peerId: ticket.request.peerId, ticketId: ticket.id })
  }
}

module.exports = { CONTENT_ACTIONS, AUXILIARY_ACTIONS, keysOnly, checkActions, activePeer, authenticate,
  localRoot, findMapping, contentGrant, commandReferences, commandRequest, contentRequest, authorizeScope, audit, invalidate }
