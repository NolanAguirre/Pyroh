const config = require('../../config')
const { createIdentityService } = require('../identity')
const { createStorageState } = require('./state')
const { createJournal } = require('./journal')
const { createCommands } = require('./commands')
const { createReplay } = require('./replay')
const { createTransfers } = require('./transfers')
const { createNativeBridge } = require('./native')
const { createOwnership } = require('./ownership')
const { createPeerJournal } = require('./peerJournal')
const { createPeerInbox } = require('./peerInbox')

// Opt-in only. Creating this facade does not scan/import legacy state, start a
// broker, trust a peer, deliver work or perform content materialization.
// options.ownership supplies trusted synchronous hooks:
// - authenticateLocal/getNegotiated: card02/card08 identity adapters
// - getHandoffRequest({ operation, input, ownership }): current authenticated
//   { auth, sessionId, from, to }, resolved before the identity -> storage locks
// - verifyQuiescence({ release, ownership, payload }): true only after verifying
//   durable stop/join, native receipts and drained native lifecycle route intents
// - verifyCheckpoint({ checkpoint, payload, release, direction }): verify actual
//   manifest/content bytes, not equality of manifest and payload hashes
// - readCheckpoint({ release, retained }): { payload, localSessionId,
//   localWorkspaceId, nativeMappings } from fully materialized durable content
// - verifyImport({ release, acceptance, imported }): verify the durable remote
//   release/quiescence receipt and every installed native receipt/mapping,
//   including destination session/workspace bindings to the signed location
// The last four hooks run under both locks, must return true where applicable,
// and must not call identity/storage APIs or perform effects. Keep sessionLock
// around native runtime operations. A fenced callback is not a later permit.
// New initialization uses bindAggregate (explicit workspaceAlias), or authorized
// epoch-one command admission. Existing aggregate journals are adopted in place.
// Postcommit projection failure is repaired with projectCommittedOwnership or
// the same handoff retry, never by undoing a release or launching the old owner.
const createLifecycleStorage = (options = {}) => {
  const writeDir = options.writeDir || config.writeDir
  // Supply these same adapters when an externally constructed identity service
  // is injected. Existing identity instances cannot be retrofitted with a fence.
  const identityOwnership = { ...options.ownership,
    withCommittedOwnership: (request, consume) => ownership.withCommittedOwnership(request, consume) }
  const identityService = options.identities || createIdentityService({ writeDir, anchorDir: options.anchorDir, ownership: identityOwnership })
  const peerId = identityService.installation().peerId
  const storage = createStorageState({ writeDir, peerId, maxBytes: options.maxBytes })
  const identities = Object.fromEntries(Object.entries(identityService).map(([name, operation]) => [name, (...args) => {
    storage.assertOutsideTransaction()
    return operation(...args)
  }]))
  const context = { ...storage, identities, withAuthorizedReplica: options.withAuthorizedReplica,
    verifySnapshot: options.verifySnapshot, verifyNativeProof: options.verifyNativeProof }
  const ownership = createOwnership(context, options.ownership)
  const { acceptPulledCommand, ...commands } = createCommands(context)
  const replay = createReplay(context)
  return { ...createJournal(context), ...commands, ...replay, ...createPeerJournal(context),
    ...createPeerInbox(context, replay, acceptPulledCommand),
    ...createTransfers(context), ...createNativeBridge(context), ...ownership, identityOwnership, identities }
}

module.exports = { createLifecycleStorage }
