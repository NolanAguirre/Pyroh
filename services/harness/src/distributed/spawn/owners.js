const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const config = require('../../config')
const store = require('../../store/sessionStore')
const fileLock = require('../../store/fileLock')
const { readJson, writeJson } = require('../../store/jsonFile')
const { validateContract, contractError } = require('../contracts')
const { load } = require('../flag')

const directory = path.join(config.writeDir, 'distributed', 'spawn', 'owners')
const ownerFile = sessionId => path.join(directory, validateContract('uuid', sessionId) + '.json')
const readOwner = sessionId => readJson(ownerFile(sessionId))
const saveOwner = mapping => writeJson(ownerFile(mapping.sessionId), mapping)

const withLaunchLock = (sessionId, change) => {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const lock = fileLock.acquire(ownerFile(sessionId) + '.lock', { nonblock: true })
  try { return change() } finally { lock.release() }
}

const parentOf = command => ({
  peerId: command.issuer.peerId, parentSessionId: command.issuer.sessionId,
  parentRunId: command.issuer.runId, commandId: command.id,
})

const mappingFor = (command, intent, session) => ({
  sessionId: command.target.sessionId, runId: command.payload.runId,
  localSessionId: session.id, localWorkspaceId: session.workspaceId,
  localRunId: null, localRequestId: null, intentId: intent.id,
  remoteParent: parentOf(command), dontReturn: command.payload.dontReturn,
  protocol: command.protocol, correlationId: command.correlationId,
  target: command.target, owner: command.owner, ancestry: command.ancestry,
})

const bindOwner = mapping => {
  const { identities } = load('runtime').services()
  const { localSessionId, localWorkspaceId, localRunId, sessionId, runId, owner, ancestry } = mapping
  identities.bindSession({ localSessionId, localWorkspaceId, sessionId, owner, ancestry })
  identities.bindRun({ localSessionId, localRunId, runId })
  // recordOwner needs a persisted native run. The dispatcher holds identity
  // and storage locks until it returns, so project under the retained session
  // lease in applyOnce's unlocked receipt phase.
  const recorded = load('ownership').recordOwner({ sessionId: localSessionId, runId: localRunId })
  if (recorded.sessionId !== sessionId || recorded.runId !== runId ||
      recorded.owner.peerId !== owner.peerId || recorded.owner.epoch !== 1) {
    throw contractError('Spawn ownership mismatch', 'id_conflict')
  }
}

// The file locates native records. Authority always comes from the canonical
// owner, applied command receipt and identity bindings, including later turns.
const ownerFor = (sessionId, runId) => {
  const mapping = readOwner(sessionId)
  if (!mapping || mapping.sessionId !== sessionId) return null
  const { storage, identities, peerId } = load('runtime').services()
  const { remoteParent, localSessionId, localWorkspaceId } = mapping
  const receipt = storage.getReceipt({ issuerPeerId: remoteParent.peerId, commandId: remoteParent.commandId })
  if (receipt?.outcome !== 'applied' || receipt.target.sessionId !== sessionId ||
      receipt.effectRunId !== mapping.runId || mapping.owner.peerId !== peerId ||
      !isDeepStrictEqual(receipt.owner, mapping.owner) || !isDeepStrictEqual(receipt.target, mapping.target) ||
      mapping.ancestry.parent?.peerId !== remoteParent.peerId ||
      mapping.ancestry.parent.sessionId !== remoteParent.parentSessionId ||
      mapping.ancestry.parent.runId !== remoteParent.parentRunId) return null
  load('ownership').assertLocalOwner(sessionId, 1)
  const aggregate = storage.getAggregate(mapping)
  if (aggregate?.localSessionId !== localSessionId || !isDeepStrictEqual(aggregate.ancestry, mapping.ancestry)) return null
  const session = store.loadSession(localSessionId, config.writeDir)
  if (!session || session.workspaceId !== localWorkspaceId || session.parentSessionId ||
      !isDeepStrictEqual(session.remoteParent, remoteParent) ||
      session.distributedIdentity?.ref.sessionId !== sessionId) return null
  const currentRunId = runId || aggregate.runId
  const entity = identities.resolveEntity(currentRunId)
  if (entity?.kind !== 'run' || entity.originPeerId !== peerId) return null
  const binding = identities.getRun(entity.localId)
  if (binding?.localSessionId !== localSessionId || binding.ref.runId !== currentRunId) return null
  return { ...mapping, runId: currentRunId, localRunId: entity.localId, session, aggregate }
}

const listOwners = () => {
  let names
  try { names = fs.readdirSync(directory) } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const owners = []
  for (const name of names) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue
    try {
      const owner = ownerFor(name.slice(0, -5))
      if (owner) owners.push(owner)
    } catch {
      process.stderr.write('distributed spawn mapping unavailable\n')
    }
  }
  return owners
}

const ownerEvent = (mapping, type, payload, { id = randomUUID(), occurredAt = Date.now(),
  causationId = mapping.remoteParent.commandId, syncBoundary = null } = {}) => {
  const { owner, protocol, ancestry, correlationId, sessionId, runId } = mapping
  const target = { ...mapping.target, runId }
  return { protocol, kind: 'event', id, type, correlationId, causationId,
    issuer: { peerId: owner.peerId, workspaceId: target.workspaceId, sessionId, runId },
    target, owner, ancestry, native: null, syncBoundary, occurredAt, payload }
}

module.exports = { readOwner, saveOwner, withLaunchLock, parentOf, mappingFor, bindOwner, ownerFor, listOwners, ownerEvent }
