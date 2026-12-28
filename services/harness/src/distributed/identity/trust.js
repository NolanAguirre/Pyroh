const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { validateContract } = require('../contracts/protocol')
const { COMMAND_TYPES } = require('../contracts/constants')
const { demand, hash, same, uuid } = require('./state')
const { workspaceIdentity } = require('./entities')
const { CONTENT_ACTIONS, AUXILIARY_ACTIONS, keysOnly, checkActions, activePeer, authenticate,
  localRoot, audit, invalidate } = require('./access')
const { publicSigningKey } = require('./signingKeys')
const { createCommandGrants } = require('./commandGrants')

const publicPeer = peer => ({ peerId: peer.peerId, endpoint: peer.endpoint, enabled: peer.enabled,
  revision: peer.revision, credentialVersion: peer.credentialVersion, enrolledAt: peer.enrolledAt, updatedAt: peer.updatedAt })
const endpointOrigin = endpoint => {
  const url = new URL(endpoint)
  demand(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/',
    'invalid_contract', 'Peer endpoint must be an HTTPS origin without credentials')
  return url.origin
}
const validPeerEndpoint = value => {
  // Reject paths and userinfo before URL parsing can normalize them away.
  if (typeof value !== 'string' || !/^https:\/\/[^\s/\\@?#%\x00-\x1f\x7f]+\/?$/i.test(value)) return false
  try {
    return !/[0-9a-f]{64}/i.test(endpointOrigin(value))
  } catch {
    return false
  }
}
const withGeneratedCredential = operation => request => {
  const credential = crypto.randomBytes(32).toString('hex')
  return { peer: operation(request, credential), credential }
}
const validInboundCredential = value => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value)
const inboundCredential = value => {
  demand(validInboundCredential(value), 'invalid_contract', 'Invalid inbound credential')
  // The outbound store and bearer authenticator use lowercase hex.
  return value.toLowerCase()
}
const mappingView = mapping => ({ id: mapping.id, peerId: mapping.peerId, remoteWorkspaceId: mapping.remoteWorkspaceId,
  targetAlias: mapping.targetAlias, localWorkspaceId: mapping.localWorkspaceId, enabled: mapping.enabled,
  operations: mapping.operations, allowPrivateContent: mapping.allowPrivateContent, actions: mapping.actions, revision: mapping.revision })

// These mutation APIs are local administrative hooks. Never expose them to an
// authenticated remote peer as a way to enroll itself or widen its own ACLs.
const createTrust = ({ transaction }, { writeDir }) => {
  const enroll = ({ peerId, endpoint }, credential) => transaction(state => {
    uuid(peerId)
    demand(peerId !== state.peerId && !state.retiredPeerIds.includes(peerId), 'id_conflict', 'Cannot enroll this installation or its retired identity')
    demand(!state.peers.some(peer => peer.peerId === peerId), 'id_conflict', 'Peer already exists, use explicit rotation or re-enrollment')
    const peer = { peerId, endpoint: endpointOrigin(endpoint), credentialHash: hash(credential), credentialVersion: 1,
      revision: 1, enabled: true, enrolledAt: Date.now(), updatedAt: Date.now() }
    state.peers.push(peer)
    audit(state, 'peer_enrolled', { peerId })
    return publicPeer(peer)
  })
  const rotate = ({ peerId, endpoint, reenroll = false }, credential) => transaction(state => {
    const peer = state.peers.find(item => item.peerId === uuid(peerId))
    demand(peer && (peer.enabled || reenroll), 'untrusted_peer', 'Revoked peers require explicit re-enrollment')
    const credentialHash = hash(credential)
    demand(credentialHash !== peer.credentialHash, 'invalid_contract', 'Rotation requires a different credential')
    if (endpoint !== undefined) peer.endpoint = endpointOrigin(endpoint)
    peer.credentialHash = credentialHash
    peer.credentialVersion += 1
    peer.revision += 1
    peer.enabled = true
    peer.updatedAt = Date.now()
    invalidate(state, ticket => ticket.request.peerId === peerId || ticket.ownershipPeers?.includes(peerId), 'credential_rotated')
    audit(state, 'credential_rotated', { peerId })
    return publicPeer(peer)
  })
  const enrollPeer = withGeneratedCredential(enroll)
  const rotateCredential = withGeneratedCredential(rotate)
  const enrollPeerWithCredential = ({ peerId, endpoint, credential }) => {
    demand(validPeerEndpoint(endpoint), 'invalid_contract', 'Invalid HTTPS endpoint')
    return enroll({ peerId, endpoint }, inboundCredential(credential))
  }
  const rotateInboundCredential = ({ peerId, credential }) =>
    rotate({ peerId }, inboundCredential(credential))
  const revokePeer = peerId => transaction(state => {
    const peer = state.peers.find(item => item.peerId === uuid(peerId))
    demand(peer, 'untrusted_peer', 'Unknown peer')
    peer.enabled = false
    peer.revision += 1
    peer.updatedAt = Date.now()
    delete peer.outboundCredential
    for (const key of (state.signingKeys || []).filter(item => item.peerId === peerId && item.enabled)) {
      key.enabled = false
      key.revision += 1
      key.revokedAt = Date.now()
    }
    for (const grant of (state.handoffGrants || []).filter(item => item.from.peerId === peerId || item.to.peerId === peerId)) {
      grant.enabled = false
      grant.revision += 1
    }
    // Re-enrollment never restores old exports, content or outbound targets.
    for (const mapping of state.mappings.filter(item => item.peerId === peerId)) {
      mapping.enabled = false
      mapping.revision += 1
    }
    for (const target of state.targets.filter(item => item.peerId === peerId)) target.enabled = false
    for (const grant of state.content.filter(item => state.mappings.some(mapping => mapping.id === item.mappingId && mapping.peerId === peerId))) {
      grant.enabled = false
      grant.revision += 1
    }
    invalidate(state, ticket => ticket.request.peerId === peerId || ticket.ownershipPeers?.includes(peerId), 'peer_revoked')
    audit(state, 'peer_revoked', { peerId })
    return publicPeer(peer)
  })
  const setOutboundCredential = ({ peerId, credential }) => transaction(state => {
    const peer = activePeer(state, peerId)
    demand(typeof credential === 'string' && /^[0-9a-f]{64}$/.test(credential), 'invalid_contract', 'Invalid outbound credential')
    peer.outboundCredential = credential
    audit(state, 'outbound_credential_changed', { peerId })
    return publicPeer(peer)
  })
  // Transport-only accessor, deliberately absent from public configuration.
  const getPeerConnection = peerId => transaction(state => {
    const peer = activePeer(state, peerId)
    demand(peer.outboundCredential, 'untrusted_peer', 'No outbound peer credential configured')
    return { peerId, endpoint: peer.endpoint, credential: peer.outboundCredential }
  })
  const authenticatePeer = auth => transaction(state => publicPeer(authenticate(state, auth)))
  const setWorkspaceMapping = ({ mapping, allowedRoot, actions = [] }) => transaction(state => {
    validateContract('workspaceMapping', mapping)
    activePeer(state, mapping.peerId)
    checkActions(actions, AUXILIARY_ACTIONS)
    const root = localRoot(mapping.localWorkspaceId, writeDir)
    demand(typeof allowedRoot === 'string' && path.isAbsolute(allowedRoot) && fs.realpathSync(allowedRoot) === root,
      'workspace_denied', 'Export root must explicitly match the local workspace root')
    const existing = state.mappings.find(item => item.peerId === mapping.peerId && item.remoteWorkspaceId === mapping.remoteWorkspaceId &&
      item.targetAlias === mapping.targetAlias)
    demand(!existing || existing.localWorkspaceId === mapping.localWorkspaceId, 'id_conflict', 'An export alias cannot silently change workspace')
    const record = { ...mapping, id: existing?.id || crypto.randomUUID(), allowedRoot: root, actions: [...actions], revision: (existing?.revision || 0) + 1 }
    if (existing) {
      invalidate(state, ticket => ticket.mappingId === existing.id, 'workspace_policy_changed')
      Object.assign(existing, record)
    } else state.mappings.push(record)
    audit(state, 'workspace_policy_changed', { peerId: mapping.peerId, mappingId: record.id })
    return { ...mappingView(record), workspaceId: workspaceIdentity(state, mapping.localWorkspaceId).workspaceId }
  })
  const disableWorkspaceMapping = mappingId => transaction(state => {
    const mapping = state.mappings.find(item => item.id === uuid(mappingId))
    demand(mapping, 'workspace_denied', 'Unknown workspace mapping')
    mapping.enabled = false
    mapping.revision += 1
    invalidate(state, ticket => ticket.mappingId === mappingId, 'workspace_revoked')
    audit(state, 'workspace_revoked', { peerId: mapping.peerId, mappingId })
    return mappingView(mapping)
  })
  const setTarget = target => transaction(state => {
    keysOnly(target, ['alias', 'peerId', 'workspaceId', 'workspaceAlias', 'localWorkspaceId', 'operations', 'enabled'])
    validateContract('alias', target.alias)
    validateContract('alias', target.workspaceAlias)
    uuid(target.workspaceId)
    activePeer(state, target.peerId)
    localRoot(target.localWorkspaceId, writeDir)
    checkActions(target.operations, COMMAND_TYPES)
    demand(typeof target.enabled === 'boolean', 'invalid_contract', 'Target enabled must be explicit')
    const record = { alias: target.alias, peerId: target.peerId, workspaceId: target.workspaceId,
      workspaceAlias: target.workspaceAlias, localWorkspaceId: target.localWorkspaceId,
      operations: [...target.operations], enabled: target.enabled }
    const existing = state.targets.find(item => item.alias === target.alias && item.localWorkspaceId === target.localWorkspaceId)
    demand(!existing || ['peerId', 'workspaceId', 'workspaceAlias'].every(key => existing[key] === record[key]),
      'id_conflict', 'A target alias cannot silently change destination')
    if (existing) Object.assign(existing, record)
    else state.targets.push(record)
    audit(state, 'target_changed', { peerId: target.peerId })
    return record
  })
  const resolveTarget = ({ alias, localWorkspaceId, operation }) => transaction(state => {
    validateContract('alias', alias)
    const target = state.targets.find(item => item.alias === alias && item.localWorkspaceId === localWorkspaceId)
    demand(target?.enabled && target.operations.includes(operation), 'workspace_denied', 'Remote target or action is not configured')
    activePeer(state, target.peerId)
    localRoot(localWorkspaceId, writeDir)
    return { peerId: target.peerId, workspaceId: target.workspaceId, workspaceAlias: target.workspaceAlias,
      issuerWorkspaceId: workspaceIdentity(state, localWorkspaceId).workspaceId }
  })
  const saveContentGrant = (state, grant, originPeerId) => {
    keysOnly(grant, ['mappingId', 'ref', 'recipientPeerId', 'actions'])
    validateContract('contentRef', grant.ref)
    uuid(grant.recipientPeerId)
    checkActions(grant.actions, CONTENT_ACTIONS)
    const mapping = state.mappings.find(item => item.id === uuid(grant.mappingId))
    demand(mapping?.enabled, 'workspace_denied', 'Content requires an enabled workspace mapping')
    activePeer(state, mapping.peerId)
    demand(grant.ref.sourcePeerId === originPeerId &&
      (originPeerId === state.peerId ? grant.recipientPeerId === mapping.peerId : originPeerId === mapping.peerId && grant.recipientPeerId === state.peerId),
    'workspace_denied', 'Only the direct content origin can authorize its recipient')
    demand(grant.ref.visibility !== 'private' || mapping.allowPrivateContent, 'workspace_denied', 'Private content is not allowed')
    const existing = state.content.find(item => item.mappingId === mapping.id && item.ref.manifestId === grant.ref.manifestId)
    demand(!existing || same(existing.ref, grant.ref) && existing.recipientPeerId === grant.recipientPeerId,
      'id_conflict', 'Manifest identity cannot be overwritten')
    const record = { id: existing?.id || crypto.randomUUID(), mappingId: mapping.id, ref: grant.ref,
      recipientPeerId: grant.recipientPeerId, actions: [...grant.actions], enabled: true, revision: (existing?.revision || 0) + 1 }
    if (existing) {
      invalidate(state, ticket => ticket.grants.some(item => item.id === existing.id), 'content_policy_changed')
      Object.assign(existing, record)
    } else state.content.push(record)
    audit(state, 'content_granted', { peerId: mapping.peerId, mappingId: mapping.id, grantId: record.id })
    return record
  }
  const grantLocalContent = grant => transaction(state => saveContentGrant(state, grant, state.peerId))
  const grantRemoteContent = (auth, grant) => transaction(state => saveContentGrant(state, grant, authenticate(state, auth).peerId))
  const revokeContent = grantId => transaction(state => {
    const grant = state.content.find(item => item.id === uuid(grantId))
    demand(grant, 'workspace_denied', 'Unknown content grant')
    grant.enabled = false
    grant.revision += 1
    invalidate(state, ticket => ticket.grants.some(item => item.id === grantId), 'content_revoked')
    audit(state, 'content_revoked', { grantId })
    return { id: grant.id, enabled: false }
  })
  const publicConfiguration = () => transaction(state => ({ peerId: state.peerId,
    peers: state.peers.map(publicPeer), mappings: state.mappings.map(mappingView), targets: state.targets,
    signingKeys: (state.signingKeys || []).map(publicSigningKey),
    handoffGrants: (state.handoffGrants || []).map(({ id, from, to, enabled, revision }) => ({ id, from, to, enabled, revision })) }))
  const listAudit = ({ after = 0, limit = 100 } = {}) => transaction(state => {
    demand(Number.isSafeInteger(after) && after >= 0 && Number.isSafeInteger(limit) && limit > 0 && limit <= 1000,
      'invalid_contract', 'Invalid audit pagination')
    const items = state.audit.slice(after, after + limit)
    return { items, next: after + items.length < state.audit.length ? after + items.length : null }
  })
  return { enrollPeer, rotateCredential, enrollPeerWithCredential, rotateInboundCredential,
    revokePeer, setOutboundCredential, getPeerConnection, authenticatePeer,
    setWorkspaceMapping, disableWorkspaceMapping, setTarget, resolveTarget, grantLocalContent, grantRemoteContent,
    revokeContent, publicConfiguration, listAudit,
    ...require('./resultGrants').createResultGrants({ transaction, writeDir, saveContentGrant }),
    ...createCommandGrants({ transaction, writeDir, saveContentGrant }) }
}

module.exports = { createTrust, validInboundCredential, validPeerEndpoint }
