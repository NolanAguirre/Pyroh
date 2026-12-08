const crypto = require('node:crypto')
const { validateContract, contentDigest, requireNegotiatedProtocol } = require('../contracts/protocol')
const { HANDOFF_PROTOCOL, OWNERSHIP_CONSUMER_APIS } = require('../contracts/constants')
const { verifyOwnershipRelease, verifyOwnershipAcceptance } = require('../contracts/ownership')
const { demand, copy, same, uuid } = require('./state')
const { synchronous } = require('./projection')
const { resolveSigningKey } = require('./signingKeys')
const { keysOnly, activePeer, authenticate, localRoot, findMapping, contentGrant, audit, invalidate } = require('./access')

const endpoint = location => ({ peerId: location.peerId, workspaceId: location.workspaceId, workspaceAlias: location.workspaceAlias })
const validateEndpoint = value => {
  keysOnly(value, ['peerId', 'workspaceId', 'workspaceAlias'])
  validateContract('ownershipLocation', { ...value, epoch: 1 })
}
const localWorkspace = (state, workspaceId) => {
  const binding = state.entities.find(item => item.kind === 'workspace' && item.originPeerId === state.peerId &&
    item.distributedId === workspaceId)
  demand(binding, 'workspace_denied', 'Ownership workspace has no local identity mapping')
  return binding.localId
}

const createOwnershipAuthorization = ({ transaction }, { writeDir, ownership }) => {
  // Explicit local administration grants the directional endpoint pair. Roots
  // are resolved locally from UUIDs, never from remote paths. Cross-peer grants
  // also require a current ordinary export mapping with ownership_handoff.
  const setOwnershipHandoffGrant = ({ from, to, enabled }) => transaction(state => {
    validateEndpoint(from)
    validateEndpoint(to)
    demand(typeof enabled === 'boolean', 'invalid_contract', 'Handoff grant enabled must be explicit')
    demand([from.peerId, to.peerId].includes(state.peerId), 'workspace_denied', 'Handoff must involve this installation')
    for (const peerId of new Set([from.peerId, to.peerId])) {
      if (peerId !== state.peerId) activePeer(state, peerId)
    }
    const roots = [from, to].filter(item => item.peerId === state.peerId).map(item => {
      const localWorkspaceId = localWorkspace(state, item.workspaceId)
      return { workspaceId: item.workspaceId, localWorkspaceId, allowedRoot: localRoot(localWorkspaceId, writeDir) }
    })
    state.handoffGrants ||= []
    const existing = state.handoffGrants.find(item => same(item.from, from) && same(item.to, to))
    const record = { id: existing?.id || crypto.randomUUID(), from: copy(from), to: copy(to), roots,
      enabled, revision: (existing?.revision || 0) + 1 }
    if (existing) {
      invalidate(state, ticket => ticket.ownershipGrantId === existing.id, 'ownership_policy_changed')
      Object.assign(existing, record)
    } else state.handoffGrants.push(record)
    audit(state, 'ownership_policy_changed', { grantId: record.id })
    return { id: record.id, from: record.from, to: record.to, enabled, revision: record.revision }
  })
  const revokeOwnershipHandoffGrant = grantId => transaction(state => {
    const grant = (state.handoffGrants || []).find(item => item.id === uuid(grantId))
    demand(grant, 'workspace_denied', 'Unknown handoff grant')
    // Revocation must remain possible when a peer or local root is unavailable.
    grant.enabled = false
    grant.revision += 1
    invalidate(state, ticket => ticket.ownershipGrantId === grant.id, 'ownership_policy_revoked')
    audit(state, 'ownership_policy_revoked', { grantId: grant.id })
    return { id: grant.id, from: grant.from, to: grant.to, enabled: false, revision: grant.revision }
  })

  const authorize = (state, request) => {
    keysOnly(request, ['auth', 'sessionId', 'from', 'to'])
    uuid(request.sessionId)
    validateContract('ownershipLocation', request.from)
    validateContract('ownershipLocation', request.to)
    const { auth, sessionId, from, to } = request
    demand(from.epoch < Number.MAX_SAFE_INTEGER && to.epoch === from.epoch + 1,
      'stale_epoch', 'Handoff requires exactly the next epoch')
    demand([from.peerId, to.peerId].includes(state.peerId) && [from.peerId, to.peerId].includes(auth?.peerId),
      'untrusted_peer', 'Handoff requires a direct endpoint sender')
    if (auth.peerId === state.peerId) {
      synchronous(ownership?.authenticateLocal)
      const authenticated = ownership.authenticateLocal(auth)
      demand(!authenticated?.then && authenticated?.peerId === state.peerId,
        'untrusted_peer', 'Current local administrative authentication is required')
    } else authenticate(state, auth)
    const peers = [...new Set([from.peerId, to.peerId])]
    const peerTrust = peers.filter(peerId => peerId !== state.peerId).map(peerId => {
      const peer = activePeer(state, peerId)
      return { peerId, revision: peer.revision, credentialVersion: peer.credentialVersion }
    })
    const keys = peers.map(peerId => resolveSigningKey(state, { peerId }))
    // The transport adapter resolves CURRENT authenticated channel negotiation.
    // Never pass wire-provided capabilities through as this adapter's output.
    synchronous(ownership?.getNegotiated)
    const negotiated = ownership.getNegotiated({ auth, peerId: peers.find(peerId => peerId !== state.peerId) || state.peerId })
    demand(!negotiated?.then, 'invalid_contract', 'Negotiation lookup must be synchronous')
    requireNegotiatedProtocol(HANDOFF_PROTOCOL, negotiated, { transferred: true })
    const grant = (state.handoffGrants || []).find(item => same(item.from, endpoint(from)) && same(item.to, endpoint(to)))
    demand(grant?.enabled, 'workspace_denied', 'Both ownership workspace endpoints require an explicit handoff grant')
    for (const root of grant.roots) {
      demand(localWorkspace(state, root.workspaceId) === root.localWorkspaceId &&
        localRoot(root.localWorkspaceId, writeDir) === root.allowedRoot,
      'workspace_denied', 'Handoff workspace root changed and requires a new grant')
    }
    let mapping = null
    if (from.peerId !== to.peerId) {
      const local = from.peerId === state.peerId ? from : to
      const remote = from.peerId === state.peerId ? to : from
      mapping = findMapping(state, { peerId: remote.peerId, remoteWorkspaceId: remote.workspaceId,
        workspaceId: local.workspaceId, targetAlias: local.workspaceAlias, action: 'ownership_handoff' }, writeDir)
    }
    const authorization = { action: 'ownership_handoff', sessionId, from: copy(from), to: copy(to) }
    return { authorization, negotiated: copy(negotiated), keys, grant, mapping, peers,
      trust: { peers: peerTrust, keys: keys.map(key => ({ peerId: key.peerId, keyId: key.keyId, revision: key.revision })),
        grantId: grant.id, grantRevision: grant.revision, mappingId: mapping?.id || null, mappingRevision: mapping?.revision || null } }
  }

  const admit = (state, request, scope) => {
    const normalized = { kind: 'ownership_handoff', requestId: request.sessionId, peerId: request.auth.peerId,
      workspaceId: (request.to.peerId === state.peerId ? request.to : request.from).workspaceId,
      ...scope.authorization, digest: contentDigest(scope.authorization) }
    const existing = state.tickets.find(ticket => ticket.request.kind === 'ownership_handoff' &&
      same(ticket.request, normalized) && same(ticket.ownershipTrust, scope.trust))
    if (existing) {
      demand(['admitted', 'executing', 'finished'].includes(existing.state), 'workspace_denied', 'Handoff authorization was invalidated')
      return existing
    }
    // Fresh explicit authorization after rotation is a new ticket. Invalidated
    // queued/in-flight tickets remain invalidated and visible to the runtime.
    const ticket = { id: crypto.randomUUID(), request: normalized, mappingId: scope.mapping?.id || null,
      ownershipGrantId: scope.grant.id, ownershipPeers: scope.peers, ownershipTrust: scope.trust,
      grants: [], state: 'admitted', admittedAt: Date.now() }
    state.tickets.push(ticket)
    audit(state, 'ownership_handoff_admitted', { peerId: request.auth.peerId, ticketId: ticket.id })
    return ticket
  }

  // Exact OWNERSHIP_CONSUMER_APIS output. This snapshot alone is NOT commit
  // permission. Use withAuthorizedOwnershipHandoff at every storage boundary.
  const authorizeOwnershipHandoff = request => transaction(state => {
    const scope = authorize(state, request)
    admit(state, request, scope)
    return scope.authorization
  })

  // Card03 integration: identity lock first, then take the canonical storage
  // fence INSIDE commit. records is {} for begin/quiesce, { release } for
  // release, or { release, acceptance } for activation/replay. Under that fence
  // the consumer still must apply contract transition/replay helpers against
  // the exact canonical revision and durable evidence, and commit all receipts,
  // checkpoint/cancellation/delivery state atomically. No identity callback or
  // projection update from inside commit. Project only after storage returns.
  const withAuthorizedOwnershipHandoff = (request, records, commit) => transaction((state, checkpoint) => {
    synchronous(commit)
    keysOnly(records, ['release', 'acceptance'])
    const scope = authorize(state, request)
    const ticket = admit(state, request, scope)
    const context = { authorization: scope.authorization, negotiated: scope.negotiated,
      trustedKey: resolveSigningKey(state, { peerId: request.from.peerId, keyId: records.release?.authentication?.keyId }),
      successorTrustedKey: resolveSigningKey(state, { peerId: request.to.peerId, keyId: records.acceptance?.authentication?.keyId }) }
    demand(!records.acceptance || records.release, 'invalid_contract', 'Acceptance requires its signed release')
    if (records.release) {
      verifyOwnershipRelease(records.release, context)
      if (records.acceptance) verifyOwnershipAcceptance(records.acceptance, records.release, context)
      if (scope.mapping) {
        const action = request.to.peerId === state.peerId ? 'materialize' : 'read'
        demand(scope.mapping.actions.includes(`content_${action}`), 'workspace_denied', 'Checkpoint content action is not allowed')
        const grant = contentGrant(state, scope.mapping, records.release.statement.checkpoint, action)
        ticket.grants = [{ id: grant.id, revision: grant.revision }]
      }
    }
    ticket.state = 'executing'
    ticket.startedAt ||= Date.now()
    checkpoint()
    let open = true
    try {
      // Keys/context are valid only under this synchronous access lock. Never
      // cache them, return them to wire callers, or sign with a private key here.
      const result = commit({ ...copy(context), ticketId: ticket.id,
        resolveTrustedKey: key => {
          demand(open && scope.peers.includes(key.peerId), 'untrusted_peer', 'Signing key resolver is outside its authorized scope')
          return resolveSigningKey(state, key)
        } })
      demand(!result?.then, 'invalid_contract', 'Handoff commit cannot return a promise')
      ticket.state = 'finished'
      ticket.outcome = 'applied'
      ticket.finishedAt = Date.now()
      audit(state, 'ownership_handoff_committed', { peerId: request.auth.peerId, ticketId: ticket.id })
      return result
    } finally { open = false }
  })

  return { setOwnershipHandoffGrant, revokeOwnershipHandoffGrant, authorizeOwnershipHandoff, withAuthorizedOwnershipHandoff }
}

module.exports = { createOwnershipAuthorization,
  ownershipAuthorizationContract: OWNERSHIP_CONSUMER_APIS.identity.authorizeOwnershipHandoff }
