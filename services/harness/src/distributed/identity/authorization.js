const crypto = require('node:crypto')
const { createDelivery, verifiedSource } = require('./delivery')
const { contentDigest } = require('../contracts/protocol')
const { demand, same, uuid } = require('./state')
const { keysOnly, authenticate, commandRequest, contentRequest, authorizeScope, audit } = require('./access')

const ticketView = ticket => ({ id: ticket.id, kind: ticket.request.kind, requestId: ticket.request.requestId,
  peerId: ticket.request.peerId, workspaceId: ticket.request.workspaceId, action: ticket.request.action,
  state: ticket.state, admittedAt: ticket.admittedAt, invalidatedAt: ticket.invalidatedAt || null, reason: ticket.reason || null })
const replayRequest = request => {
  keysOnly(request, ['id', 'remoteWorkspaceId', 'workspaceId', 'targetAlias', 'replay'])
  uuid(request.id)
  // The wire replay request remains unchanged. Local access context supplies
  // the requesting workspace and export alias, which are not wire fields.
  require('../contracts/protocol').validateContract('replayRequest', request.replay)
  demand(request.replay.workspaceId === request.workspaceId, 'workspace_denied', 'Replay workspace mismatch')
  return { kind: 'replay', requestId: request.id, digest: contentDigest(request), remoteWorkspaceId: request.remoteWorkspaceId,
    workspaceId: request.workspaceId, targetAlias: request.targetAlias, action: 'replay', refs: [] }
}

const createAuthorization = ({ transaction }, { writeDir }) => {
  const admit = (state, auth, request) => admitPeer(state, authenticate(state, auth), request)
  const admitPeer = (state, peer, request) => {
    demand(!request.peerId || request.peerId === peer.peerId, 'untrusted_peer', 'Issuer does not match authenticated peer')
    request.peerId = peer.peerId
    request.targetPeerId ||= state.peerId
    const { mapping, grants } = authorizeScope(state, request, writeDir)
    const existing = state.tickets.find(item => item.request.peerId === peer.peerId && item.request.kind === request.kind &&
      item.request.requestId === request.requestId)
    if (existing) {
      demand(same(existing.request, request), 'id_conflict', 'Authorization ID was reused with another request')
      recheck(state, existing, { allowFinished: true })
      return ticketView(existing)
    }
    const ticket = { id: crypto.randomUUID(), request, peerRevision: peer.revision, credentialVersion: peer.credentialVersion,
      mappingId: mapping.id, mappingRevision: mapping.revision,
      grants: grants.map(grant => ({ id: grant.id, revision: grant.revision })), state: 'admitted', admittedAt: Date.now() }
    state.tickets.push(ticket)
    audit(state, 'request_admitted', { peerId: peer.peerId, mappingId: mapping.id, ticketId: ticket.id })
    return ticketView(ticket)
  }
  const recheck = (state, ticket, { allowFinished = false } = {}) => {
    demand(['admitted', 'executing'].includes(ticket.state) || allowFinished && ticket.state === 'finished',
      'workspace_denied', 'Authorization is no longer usable')
    const scope = authorizeScope(state, ticket.request, writeDir)
    // A retry may retrieve its existing receipt under CURRENT permissions.
    // Finished authorization can never enter withAuthorizedEffect again.
    if (allowFinished && ticket.state === 'finished') return scope
    demand(scope.peer.revision === ticket.peerRevision && scope.peer.credentialVersion === ticket.credentialVersion,
      'untrusted_peer', 'Peer trust changed after admission')
    demand(scope.mapping.id === ticket.mappingId && scope.mapping.revision === ticket.mappingRevision &&
      same(scope.grants.map(grant => ({ id: grant.id, revision: grant.revision })), ticket.grants),
    'workspace_denied', 'Workspace or content permissions changed after admission')
    return scope
  }
  const findTicket = (state, ticketId, request) => {
    const ticket = state.tickets.find(item => item.id === uuid(ticketId))
    demand(ticket, 'workspace_denied', 'Unknown authorization')
    const normalized = ticket.request.kind === 'command' ? commandRequest(request)
      : ticket.request.kind === 'content' ? contentRequest(request) : replayRequest(request)
    normalized.peerId ||= ticket.request.peerId
    normalized.targetPeerId ||= state.peerId
    demand(same(normalized, ticket.request), 'id_conflict', 'Request changed since authorization')
    return ticket
  }
  const authorizeCommand = (auth, command) => transaction(state => admit(state, auth, commandRequest(command)))
  const authorizeCommandRead = (ticketId, command, ref) => transaction(state => {
    const ticket = findTicket(state, ticketId, command)
    recheck(state, ticket)
    const request = ticket.request
    demand(request.kind === 'command' && request.refs.some(item => same(item, ref)) &&
      ref.sourcePeerId === request.peerId, 'workspace_denied', 'Unbound command content')
    authorizeScope(state, { ...request, kind: 'content', action: 'content_read', refs: [ref] }, writeDir)
    return ticketView(ticket)
  })
  const authorizeContent = (auth, request) => transaction(state => admit(state, auth, contentRequest(request)))
  const authorizePulledContent = (handle, request) => transaction(state => {
    const proof = require('../http/client').verifiedContent(handle)
    const { exchange, scope } = proof
    const peer = proof.event ? require('./resultGrants').resultSource(state, proof) : verifiedSource(state, exchange).peer
    const normalized = contentRequest(request)
    const mapping = state.mappings.find(item => item.id === scope.mappingId)
    demand(mapping?.enabled && mapping.revision === scope.revision &&
      (request.action === 'manifest' ? request.id === scope.request.id : ['chunk', 'finalize'].includes(request.action)) &&
      same({ ...request, id: scope.request.id, action: 'manifest' }, scope.request),
    'workspace_denied', 'Content pull scope changed')
    return admitPeer(state, peer, normalized)
  })
  const authorizeReplay = (auth, request) => transaction(state => {
    const normalized = replayRequest(request)
    demand(request.replay.peerId === auth?.peerId && request.replay.ownerPeerId === state.peerId,
      'untrusted_peer', 'Replay peer or owner mismatch')
    return admit(state, auth, normalized)
  })
  const reauthorize = (ticketId, request) => transaction(state => {
    const ticket = findTicket(state, ticketId, request)
    recheck(state, ticket)
    return ticketView(ticket)
  })
  // Use at each effect/chunk/finalize boundary. The synchronous callback runs
  // under the same lock as revocation and receives ONLY the locally pinned root.
  // It must reserve/commit the effect in the authoritative store, including
  // epoch/state/cancellation/expiry fencing there. This is not an effect receipt
  // or dedup ledger. Never dispatch from the earlier reauthorize snapshot.
  const withAuthorizedEffect = (ticketId, request, effect) => transaction((state, checkpoint) => {
    demand(typeof effect === 'function' && effect.constructor.name !== 'AsyncFunction', 'invalid_contract', 'A synchronous effect callback is required')
    const ticket = findTicket(state, ticketId, request)
    const { mapping } = recheck(state, ticket)
    ticket.state = 'executing'
    ticket.startedAt ||= Date.now()
    checkpoint()
    const result = effect({ ticket: ticketView(ticket), localWorkspaceId: mapping.localWorkspaceId, allowedRoot: mapping.allowedRoot })
    demand(!result?.then, 'invalid_contract', 'An effect callback cannot return a promise')
    return result
  })
  const finishAuthorization = ({ ticketId, outcome }) => transaction(state => {
    demand(['applied', 'cancelled', 'failed'].includes(outcome), 'invalid_contract', 'Invalid effect completion outcome')
    const ticket = state.tickets.find(item => item.id === uuid(ticketId))
    demand(ticket, 'workspace_denied', 'Unknown authorization')
    if (ticket.state === 'finished') {
      demand(ticket.outcome === outcome, 'id_conflict', 'Effect outcome is already recorded')
      return ticketView(ticket)
    }
    demand(['executing', 'stop_required', 'abort_required'].includes(ticket.state), 'workspace_denied', 'No executing effect to finish')
    // Applied may mean that an effect committed before a revocation. Preserve
    // that fact rather than reporting rollback or permission to start again.
    ticket.state = 'finished'
    ticket.outcome = outcome
    ticket.finishedAt = Date.now()
    audit(state, 'effect_finished', { peerId: ticket.request.peerId, ticketId })
    return ticketView(ticket)
  })
  const listInvalidatedWork = ({ after = 0, limit = 100 } = {}) => transaction(state => {
    demand(Number.isSafeInteger(after) && after >= 0 && Number.isSafeInteger(limit) && limit > 0 && limit <= 1000,
      'invalid_contract', 'Invalid authorization pagination')
    const pending = state.tickets.filter(item => ['invalidated', 'stop_required', 'abort_required'].includes(item.state))
    const items = pending.slice(after, after + limit).map(ticketView)
    return { items, next: after + items.length < pending.length ? after + items.length : null }
  })
  return { authorizeCommand, authorizeCommandRead, authorizeContent, authorizePulledContent, authorizeReplay,
    reauthorize, withAuthorizedEffect, finishAuthorization, listInvalidatedWork,
    ...createDelivery({ transaction }, { writeDir }, admitPeer, recheck) }
}

module.exports = { createAuthorization }
