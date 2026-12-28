const { demand, hash, same } = require('./state')
const { activePeer, authenticate, findMapping, localRoot, commandRequest } = require('./access')
const { workspaceIdentity } = require('./entities')
const { validateHelloTime } = require('../contracts')

const stamp = (state, peer) => ({
  local: state.peerId, peerId: peer.peerId, endpoint: peer.endpoint, revision: peer.revision,
  credentialVersion: peer.credentialVersion, outboundHash: hash(peer.outboundCredential),
})

const verifiedSource = (state, context) => {
  const { trust, page, offset } = require('../http/client').verifiedPage(context)
  const peer = activePeer(state, trust.peerId)
  demand(peer.outboundCredential && same(stamp(state, peer), trust), 'untrusted_peer', 'Peer connection changed')
  validateHelloTime(page.hello, Date.now())
  return { peer, page, offset }
}

const targetPermission = (state, peer, command, writeDir) => {
  demand(command.issuer.peerId === state.peerId && command.owner.peerId === peer.peerId &&
    command.target.peerId === peer.peerId && command.owner.epoch === 1, 'untrusted_peer', 'Wrong command destination')
  const target = state.targets.find(item => item.enabled && item.peerId === peer.peerId &&
    item.workspaceId === command.target.workspaceId && item.workspaceAlias === command.target.workspaceAlias &&
    item.operations.includes(command.type) && workspaceIdentity(state, item.localWorkspaceId).workspaceId === command.issuer.workspaceId)
  demand(target, 'workspace_denied', 'No enabled target for this issuer and operation')
  localRoot(target.localWorkspaceId, writeDir)
}

// The scope is valid only for the duration of the identity transaction.
// applyNextEvent reads a fresh copy from disk, so compare its full value.
const replicaScopes = new WeakMap()
const scoped = (consume, allowed) => {
  const context = {}
  replicaScopes.set(context, allowed)
  try { return consume(context) } finally { replicaScopes.delete(context) }
}
const withAuthorizedReplica = (context, envelope, change) => {
  const allowed = replicaScopes.get(context)
  demand(allowed && (allowed.has(envelope) || [...allowed].some(item => same(item, envelope))),
    'workspace_denied', 'Missing replica authorization')
  return change()
}

// The callback sees only a synchronous ACL check. The identity lock stays
// outside the storage transaction throughout page selection and ACK commit.
const createDelivery = ({ transaction }, { writeDir }, admitPeer, recheck) => {
  const eventPermission = (state, peer, event, command) => {
    if (event.type !== 'parent_delivery') return targetPermission(state, peer, command, writeDir)
    demand(command.issuer.peerId === peer.peerId && command.owner.peerId === state.peerId,
      'untrusted_peer', 'Wrong result recipient')
    findMapping(state, { ...commandRequest(command), action: 'replay' }, writeDir)
  }
  const getPullConnection = peerId => transaction(state => {
    const peer = activePeer(state, peerId)
    demand(peer.outboundCredential, 'untrusted_peer', 'Outbound credential required')
    return { endpoint: peer.endpoint, credential: peer.outboundCredential, trust: stamp(state, peer) }
  })

  const withPeerDelivery = (auth, consume) => transaction(state => {
    const peer = authenticate(state, auth)
    return consume((item, command) => {
      const { envelope, receipt } = item
      demand(envelope.issuer.peerId === state.peerId, 'untrusted_peer', 'Forwarding is forbidden')
      if (envelope.kind === 'command') return targetPermission(state, peer, envelope, writeDir)
      if (envelope.type === 'parent_delivery') {
        targetPermission(state, peer, command, writeDir)
        const { child, parent } = envelope.payload
        return findMapping(state, { peerId: peer.peerId, workspaceId: parent.workspaceId,
          remoteWorkspaceId: child.workspaceId, targetAlias: envelope.target.workspaceAlias, action: 'replay' }, writeDir)
      }
      demand(envelope.owner.peerId === state.peerId && command.issuer.peerId === peer.peerId &&
        command.owner.peerId === state.peerId, 'untrusted_peer', 'Only local history for its direct issuer can be replayed')
      const request = commandRequest(command)
      findMapping(state, { ...request, action: 'replay' }, writeDir)
      if (receipt) {
        demand(receipt.issuerPeerId === peer.peerId, 'untrusted_peer', 'Wrong receipt recipient')
        findMapping(state, request, writeDir)
      }
    })
  })

  const withVerifiedPull = (context, consume) => transaction((state, checkpoint) => {
    const { peer, page, offset } = verifiedSource(state, context)
    const tickets = new Map()
    const allowed = new Set()
    for (const item of page.items) {
      const { envelope, intent } = item
      if (envelope.kind !== 'command') continue
      const request = commandRequest(envelope)
      demand(request.peerId === peer.peerId && envelope.owner.peerId === state.peerId && envelope.owner.epoch === 1,
        'untrusted_peer', 'Pulled command source or owner changed')
      const view = admitPeer(state, peer, request)
      const ticket = state.tickets.find(candidate => candidate.id === view.id)
      if (ticket.state !== 'finished') {
        recheck(state, ticket)
        ticket.state = 'executing'
        ticket.startedAt ||= Date.now()
      }
      tickets.set(envelope, { id: ticket.id, state: ticket.state })
      if (intent) allowed.add(intent)
    }
    // Save tickets only after the entire page passes admission, but before
    // lifecycle commit. This checkpoint uses the already-held identity lock.
    const saveTickets = () => {
      if (tickets.size) checkpoint()
    }
    const authorizeEvent = (item, command) => {
      eventPermission(state, peer, item.envelope, command)
      allowed.add(item.envelope)
      if (item.receipt) allowed.add(item.receipt)
    }
    return scoped(replica => consume({ page, tickets, offset, replica, authorizeEvent, saveTickets }), allowed)
  })

  const withReplicaEvent = (event, command, consume) => transaction(state => {
    const peer = activePeer(state, event.owner.peerId)
    eventPermission(state, peer, event, command)
    return scoped(consume, new Set([event]))
  })

  return { getPullConnection, withPeerDelivery, withVerifiedPull, withReplicaEvent }
}

module.exports = { createDelivery, withAuthorizedReplica, targetPermission, verifiedSource, stamp }
