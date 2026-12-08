const { HANDOFF_PROTOCOL, PROTOCOL, validateContract, validateOwnershipFence } = require('../contracts')
const { demand, copy, same, keyOf } = require('./state')

const initialOwnership = ({ sessionId, origin, ancestry, current }) => validateContract('ownershipState', {
  protocol: HANDOFF_PROTOCOL, sessionId, origin: copy(origin), ancestry: copy(ancestry), current: copy(current),
  phase: 'active', revision: 1, predecessorReleaseSha256: null, handoff: null,
})

// Only initial epoch-one admission/binding can initialize authority. Existing
// aggregates can be adopted without rewriting their journals or native IDs.
// A replica, projection or an envelope with a larger epoch cannot transfer it.
const initializeOwnership = (state, { target, owner, ancestry, origin }) => {
  const current = state.ownership[target.sessionId]
  if (current) return current
  demand(owner.peerId === state.peerId && target.peerId === state.peerId && owner.epoch === 1,
    'Initial local ownership is required', 'stale_epoch')
  const previous = Object.values(state.aggregates).filter(item => item.target.sessionId === target.sessionId)
  demand(previous.every(item => same(item.owner, owner) && item.target.workspaceId === target.workspaceId && same(item.ancestry, ancestry)),
    'Existing aggregate conflicts with initial ownership', 'id_conflict')
  const ref = { peerId: target.peerId, workspaceId: target.workspaceId, sessionId: target.sessionId }
  return state.ownership[target.sessionId] = initialOwnership({ sessionId: target.sessionId, origin: origin || ref, ancestry,
    current: { ...owner, workspaceId: target.workspaceId, workspaceAlias: target.workspaceAlias } })
}

const fenceEnvelope = (state, envelope, reconciliation = null) => {
  const { target, owner } = envelope
  demand(owner.peerId === state.peerId && target.peerId === state.peerId, 'Only the local owner can write', 'wrong_owner')
  let current = state.ownership[target.sessionId]
  if (!current) {
    const aggregate = state.aggregates[keyOf(envelope)]
    demand(aggregate, 'Initialize canonical ownership before writing', 'stale_state')
    current = initializeOwnership(state, aggregate)
  }
  const request = { sessionId: target.sessionId, owner, workspaceId: target.workspaceId, protocol: envelope.protocol || PROTOCOL }
  if (current.phase === 'quiescing' && reconciliation) {
    const saved = state.commands[`${reconciliation.command.issuer.peerId}:${reconciliation.command.id}`]
    demand(saved === reconciliation && saved.effectIntent && keyOf(saved.command) === keyOf(envelope),
      'Quiescing only permits reconciliation of a recorded effect', 'owner_busy')
    validateOwnershipFence({ ...current, phase: 'active', handoff: null }, request)
  } else validateOwnershipFence(current, request)
  if (envelope.ancestry) demand(same(current.ancestry, envelope.ancestry), 'Immutable ancestry changed', 'id_conflict')
  return current
}

// Replica traffic never creates or replaces authority. Epoch-one historical
// replicas retain their existing behavior until a signed handoff is imported.
const fenceReplica = (state, envelope) => {
  const current = state.ownership[envelope.target.sessionId]
  if (!current) {
    demand(envelope.owner.epoch === 1, 'Transferred replica requires committed ownership', 'stale_epoch')
    demand(!Object.values(state.aggregates).some(item => item.target.sessionId === envelope.target.sessionId &&
      (!same(item.owner, envelope.owner) || item.target.workspaceId !== envelope.target.workspaceId)),
    'Replica owner epoch is not assigned', 'stale_epoch')
    return
  }
  validateOwnershipFence(current, { sessionId: envelope.target.sessionId, owner: envelope.owner,
    workspaceId: envelope.target.workspaceId, protocol: envelope.protocol || PROTOCOL })
  demand(!envelope.ancestry || same(current.ancestry, envelope.ancestry), 'Replica ancestry changed', 'id_conflict')
}

module.exports = { initialOwnership, initializeOwnership, fenceEnvelope, fenceReplica }
