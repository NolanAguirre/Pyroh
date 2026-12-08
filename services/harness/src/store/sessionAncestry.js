const paths = require('./paths')
const { readJson, readJsonAsync } = require('./jsonFile')

const hasLineage = (session) => Array.isArray(session.lineage) &&
  session.lineage.every(id => typeof id === 'string') &&
  new Set(session.lineage).size === session.lineage.length &&
  !session.lineage.includes(session.id) &&
  (session.parentSessionId ? session.lineage.at(-1) === session.parentSessionId : session.lineage.length === 0)

const complete = (session, lineage) => ({
  ...session,
  parentSessionId: session.parentSessionId || null,
  rootSessionId: session.rootSessionId || lineage[0] || session.id,
  lineage,
  depth: lineage.length,
})

// Existing files acquire cached ancestry on their next ordinary write.
const withAncestry = (session, writeDir, seen = new Set()) => {
  if (!session) return session
  if (seen.has(session.id)) throw new Error(`Session ancestry cycle at ${session.id}`)
  if (hasLineage(session)) return complete(session, session.lineage)
  seen.add(session.id)
  const parent = session.parentSessionId
    ? withAncestry(readJson(paths.sessionFile(session.parentSessionId, writeDir), null), writeDir, seen)
    : null
  return complete(session, parent ? [...parent.lineage, parent.id] : session.parentSessionId ? [session.parentSessionId] : [])
}

const withAncestryAsync = async (session, writeDir, seen = new Set()) => {
  if (!session) return session
  if (seen.has(session.id)) throw new Error(`Session ancestry cycle at ${session.id}`)
  if (hasLineage(session)) return complete(session, session.lineage)
  seen.add(session.id)
  const parent = session.parentSessionId
    ? await withAncestryAsync(await readJsonAsync(paths.sessionFile(session.parentSessionId, writeDir), null), writeDir, seen)
    : null
  return complete(session, parent ? [...parent.lineage, parent.id] : session.parentSessionId ? [session.parentSessionId] : [])
}

// Distributed ancestry is fixed at binding time. Native detach/fork behavior
// may change local parent fields without rewriting this historical ancestry.
const withDistributedAncestry = (session, binding) => {
  const { validateContract } = require('../distributed/contracts/protocol')
  const { validateAncestry } = require('../distributed/identity/entities')
  if (binding.localSessionId !== session.id || binding.localWorkspaceId !== session.workspaceId) {
    throw Object.assign(new Error('Distributed session binding mismatch'), { code: 'id_conflict', status: 409 })
  }
  validateContract('sessionRef', binding.ref)
  validateContract('sessionRef', binding.origin)
  validateContract('owner', binding.owner)
  validateAncestry(binding.ancestry, binding.ownershipRevision === undefined ? binding.ref : binding.origin)
  if (binding.ownershipRevision !== undefined) {
    validateContract('ownershipLocation', binding.ownershipLocation)
    validateContract('uuid', binding.installationPeerId)
    if (!Number.isSafeInteger(binding.ownershipRevision) || binding.ownershipRevision < 1 ||
        !['active', 'quiescing', 'released'].includes(binding.ownershipPhase) ||
        binding.ref.sessionId !== binding.origin.sessionId || binding.ref.peerId !== binding.owner.peerId ||
        binding.ownershipLocation.peerId !== binding.owner.peerId || binding.ownershipLocation.epoch !== binding.owner.epoch ||
        binding.ownershipLocation.workspaceId !== binding.ref.workspaceId) {
      throw Object.assign(new Error('Invalid distributed ownership projection'), { code: 'id_conflict', status: 409 })
    }
  }
  return { ...session, distributedIdentity: {
    ref: binding.ref, origin: binding.origin, owner: binding.owner, ancestry: binding.ancestry,
    ...(binding.ownershipRevision === undefined ? {} : {
      installationPeerId: binding.installationPeerId, ownershipRevision: binding.ownershipRevision,
      ownershipPhase: binding.ownershipPhase, ownershipLocation: binding.ownershipLocation,
    }),
  } }
}

module.exports = { withAncestry, withAncestryAsync, withDistributedAncestry }
