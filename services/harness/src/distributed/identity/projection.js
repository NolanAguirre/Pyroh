const { validateContract } = require('../contracts/protocol')
const { OWNERSHIP_CONSUMER_APIS } = require('../contracts/constants')
const { demand, copy, same } = require('./state')

const synchronous = callback => demand(typeof callback === 'function' && callback.constructor.name !== 'AsyncFunction',
  'invalid_contract', 'A synchronous ownership callback is required')

// Implements OWNERSHIP_CONSUMER_APIS.identity.projectOwnership. The injected
// adapter is trusted local storage code, never request data. It must read the
// single committed canonical record and hold its fence through consume(state).
// Lock order everywhere: identity access lock -> canonical storage lock.
// It must call consume exactly once, synchronously, with ownershipState | null.
// No identity API may be called recursively while either lock is held.
const withCommittedOwnership = (ownership, sessionId, consume) => {
  synchronous(ownership?.withCommittedOwnership)
  let open = true
  let calls = 0
  let result
  try {
    const returned = ownership.withCommittedOwnership({ sessionId }, committed => {
      demand(open && calls === 0, 'invalid_contract', 'Invalid canonical ownership callback')
      calls += 1
      if (committed !== null) {
        validateContract('ownershipState', committed)
        demand(committed.sessionId === sessionId, 'id_conflict', 'Canonical ownership session mismatch')
      }
      result = consume(committed === null ? null : copy(committed))
      demand(!result?.then, 'invalid_contract', 'Ownership projection cannot be asynchronous')
      return result
    })
    demand(!returned?.then && calls === 1, 'invalid_contract', 'Canonical ownership adapter must finish synchronously')
    return result
  } finally { open = false }
}

const projectionFields = committed => ({
  ref: { peerId: committed.current.peerId, workspaceId: committed.current.workspaceId, sessionId: committed.sessionId },
  origin: copy(committed.origin), owner: { peerId: committed.current.peerId, epoch: committed.current.epoch },
  ancestry: copy(committed.ancestry), ownershipRevision: committed.revision,
  ownershipPhase: committed.phase, ownershipLocation: copy(committed.current),
})
const projectionSnapshot = binding => ({ ref: copy(binding.ref), origin: copy(binding.origin),
  owner: copy(binding.owner), ancestry: copy(binding.ancestry),
  ...(binding.ownershipRevision === undefined ? {} : {
    ownershipRevision: binding.ownershipRevision, ownershipPhase: binding.ownershipPhase,
    ownershipLocation: copy(binding.ownershipLocation),
  }) })

const projectBinding = (state, binding, committed) => {
  const fields = projectionFields(committed)
  const localWorkspace = committed.current.peerId === state.peerId
    ? state.entities.find(item => item.kind === 'workspace' && item.originPeerId === state.peerId &&
      item.distributedId === committed.current.workspaceId) : null
  demand(committed.current.peerId !== state.peerId || localWorkspace,
    'workspace_denied', 'Assigned workspace requires an explicit local identity mapping')
  demand(same(binding.origin, fields.origin) && same(binding.ancestry, fields.ancestry) &&
    binding.ref.sessionId === committed.sessionId, 'id_conflict', 'Ownership changed immutable session identity')
  if (committed.current.epoch === binding.owner.epoch) {
    demand(binding.ref.peerId === fields.ref.peerId && binding.ref.workspaceId === fields.ref.workspaceId &&
      (!binding.ownershipLocation || same(binding.ownershipLocation, committed.current)),
    'id_conflict', 'Owner location cannot change within an epoch')
    const phases = ['active', 'quiescing', 'released']
    demand(binding.ownershipPhase === undefined || phases.indexOf(committed.phase) >= phases.indexOf(binding.ownershipPhase),
      'stale_epoch', 'Quiescing or released ownership cannot be reactivated at the same epoch')
  }
  if (binding.ownershipRevision !== undefined) {
    demand(committed.revision >= binding.ownershipRevision && committed.current.epoch >= binding.owner.epoch,
      'stale_epoch', 'Ownership projection cannot roll back')
    if (committed.revision === binding.ownershipRevision) {
      demand(same(projectionSnapshot(binding), fields), 'id_conflict', 'Conflicting ownership at the same revision')
      return binding
    }
  } else {
    demand(committed.current.epoch >= binding.owner.epoch, 'stale_epoch', 'Ownership epoch cannot roll back')
  }
  binding.ownershipHistory = [...(binding.ownershipHistory || []), {
    localWorkspaceId: binding.localWorkspaceId, ...projectionSnapshot(binding),
  }]
  Object.assign(binding, fields, { installationPeerId: state.peerId,
    localWorkspaceId: localWorkspace?.localId || binding.localWorkspaceId })
  for (const run of state.runs.filter(item => item.localSessionId === binding.localSessionId)) {
    demand(same(run.ancestry, binding.ancestry) && same(run.origin, { ...binding.origin, runId: run.ref.runId }),
      'id_conflict', 'Ownership changed immutable run identity')
    run.ownershipHistory = [...(run.ownershipHistory || []), projectionSnapshot(run)]
    Object.assign(run, copy(fields), { ref: { ...fields.ref, runId: run.ref.runId }, origin: run.origin,
      installationPeerId: state.peerId })
  }
  return binding
}

const repairBinding = (state, binding, ownership) => {
  if (!binding) return null
  if (!ownership?.withCommittedOwnership) {
    demand(binding.ownershipRevision === undefined, 'owner_busy', 'Canonical ownership adapter is required for projected identities')
    return binding
  }
  return withCommittedOwnership(ownership, binding.ref.sessionId, committed => {
    if (committed) return projectBinding(state, binding, committed)
    demand(binding.ownershipRevision === undefined, 'id_conflict', 'Canonical ownership record is missing')
    return binding
  })
}

module.exports = { synchronous, withCommittedOwnership, projectionFields, projectBinding, repairBinding,
  ownershipProjectionContract: OWNERSHIP_CONSUMER_APIS.identity.projectOwnership }
