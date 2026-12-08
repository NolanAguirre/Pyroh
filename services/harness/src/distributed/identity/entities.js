const crypto = require('node:crypto')
const { validateContract } = require('../contracts/protocol')
const { DEFAULTS } = require('../contracts/constants')
const { demand, same, uuid } = require('./state')

const ENTITY_KINDS = ['workspace', 'session', 'run', 'command', 'event', 'result', 'question', 'manifest']
const sessionPart = ref => ({ peerId: ref.peerId, workspaceId: ref.workspaceId, sessionId: ref.sessionId })

const mapEntity = (state, { kind, localId, originPeerId = state.peerId, distributedId }) => {
  demand(ENTITY_KINDS.includes(kind), 'invalid_contract', 'Unknown identity kind')
  validateContract('localId', localId)
  uuid(originPeerId)
  if (distributedId !== undefined) uuid(distributedId)
  const existing = state.entities.find(item => item.originPeerId === originPeerId && item.kind === kind && item.localId === localId)
  if (existing) {
    demand(distributedId === undefined || existing.distributedId === distributedId, 'id_conflict', 'Local identity is already bound')
    return existing
  }
  const id = distributedId || crypto.randomUUID()
  demand(!state.entities.some(item => item.distributedId === id), 'id_conflict', 'Distributed identity is already bound')
  const record = { kind, localId, originPeerId, distributedId: id }
  state.entities.push(record)
  return record
}
const workspaceIdentity = (state, localWorkspaceId) => {
  demand(/^w_[a-zA-Z0-9_]+$/.test(localWorkspaceId), 'invalid_contract', 'Invalid local workspace ID')
  const mapping = mapEntity(state, { kind: 'workspace', localId: localWorkspaceId })
  return { peerId: state.peerId, workspaceId: mapping.distributedId }
}
const validateAncestry = (ancestry, ref) => {
  validateContract('ancestry', ancestry)
  demand(ancestry.depth === ancestry.ancestors.length && ancestry.depth <= DEFAULTS.maxAncestryDepth,
    'invalid_contract', 'Invalid ancestry depth')
  const ids = [...ancestry.ancestors.map(item => item.sessionId), ref.sessionId]
  demand(new Set(ids).size === ids.length, 'id_conflict', 'Distributed ancestry cycle')
  demand(ancestry.depth ? same(ancestry.parent, ancestry.ancestors.at(-1)) && same(ancestry.root, sessionPart(ancestry.ancestors[0]))
    : ancestry.parent === null && same(ancestry.root, ref), 'id_conflict', 'Distributed ancestry does not match its root and parent')
  return ancestry
}

const createEntities = ({ transaction }) => {
  const ensureEntity = binding => transaction(state => mapEntity(state, binding))
  const findEntity = ({ kind, localId, originPeerId }) => transaction(state =>
    state.entities.find(item => item.kind === kind && item.localId === localId && item.originPeerId === (originPeerId || state.peerId)) || null)
  const resolveEntity = distributedId => transaction(state => state.entities.find(item => item.distributedId === uuid(distributedId)) || null)
  const ensureWorkspace = localWorkspaceId => transaction(state => workspaceIdentity(state, localWorkspaceId))
  const getSession = localSessionId => transaction(state => state.sessions.find(item => item.localSessionId === localSessionId) || null)
  const bindSession = ({ localSessionId, localWorkspaceId, sessionId, origin, owner, ancestry, parent = null }) => transaction(state => {
    const workspace = workspaceIdentity(state, localWorkspaceId)
    const assignedOwner = owner || { peerId: state.peerId, epoch: 1 }
    validateContract('owner', assignedOwner)
    const existing = state.sessions.find(item => item.localSessionId === localSessionId)
    const mapping = mapEntity(state, { kind: 'session', localId: localSessionId,
      originPeerId: origin?.peerId || state.peerId, distributedId: sessionId })
    const ref = { peerId: assignedOwner.peerId, workspaceId: workspace.workspaceId, sessionId: mapping.distributedId }
    demand(assignedOwner.peerId === state.peerId, 'wrong_owner', 'Local session bindings require this installation as owner')
    const originRef = origin || ref
    validateContract('sessionRef', originRef)
    demand(originRef.sessionId === ref.sessionId, 'id_conflict', 'Origin session ID mismatch')
    let lineage = ancestry
    if (!lineage && parent) {
      validateContract('runRef', parent.ref)
      validateAncestry(parent.ancestry, sessionPart(parent.ref))
      lineage = { root: parent.ancestry.root, parent: parent.ref,
        ancestors: [...parent.ancestry.ancestors, parent.ref], depth: parent.ancestry.depth + 1 }
    }
    lineage ||= { root: ref, parent: null, ancestors: [], depth: 0 }
    validateAncestry(lineage, ref)
    const record = { localSessionId, localWorkspaceId, ref, origin: originRef, owner: assignedOwner, ancestry: lineage }
    demand(!existing || same(existing, record), 'id_conflict', 'Session origin, owner and ancestry are immutable')
    if (!existing) state.sessions.push(record)
    return existing || record
  })
  const bindRun = ({ localSessionId, localRunId, runId, originPeerId }) => transaction(state => {
    const session = state.sessions.find(item => item.localSessionId === localSessionId)
    demand(session, 'id_conflict', 'Bind the session before binding its runs')
    demand(originPeerId === undefined || originPeerId === session.origin.peerId, 'id_conflict', 'Run origin must match its session origin')
    const mapping = mapEntity(state, { kind: 'run', localId: localRunId,
      originPeerId: originPeerId || session.origin.peerId, distributedId: runId })
    const record = { localSessionId, localRunId, ref: { ...session.ref, runId: mapping.distributedId },
      origin: { ...session.origin, runId: mapping.distributedId }, owner: session.owner, ancestry: session.ancestry }
    const existing = state.runs.find(item => item.localRunId === localRunId)
    demand(!existing || same(existing, record), 'id_conflict', 'Run identity is already bound')
    if (!existing) state.runs.push(record)
    return existing || record
  })
  const getRun = localRunId => transaction(state => state.runs.find(item => item.localRunId === localRunId) || null)
  const isRetiredPeer = peerId => transaction(state => state.retiredPeerIds.includes(uuid(peerId)))
  return { ensureEntity, findEntity, resolveEntity, ensureWorkspace, bindSession, getSession, bindRun, getRun, isRetiredPeer }
}

module.exports = { createEntities, workspaceIdentity, validateAncestry }
