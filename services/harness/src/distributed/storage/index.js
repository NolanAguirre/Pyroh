const config = require('../../config')
const { createIdentityService } = require('../identity')
const { createStorageState } = require('./state')
const { createJournal } = require('./journal')
const { createCommands } = require('./commands')
const { createReplay } = require('./replay')
const { createTransfers } = require('./transfers')
const { createNativeBridge } = require('./native')

// Opt-in only. Creating this facade does not scan/import legacy state, start a
// broker, trust a peer, deliver work or perform content materialization.
const createLifecycleStorage = (options = {}) => {
  const writeDir = options.writeDir || config.writeDir
  const identities = options.identities || createIdentityService({ writeDir, anchorDir: options.anchorDir })
  const peerId = identities.installation().peerId
  const storage = createStorageState({ writeDir, peerId, maxBytes: options.maxBytes })
  const context = { ...storage, identities, withAuthorizedReplica: options.withAuthorizedReplica,
    verifySnapshot: options.verifySnapshot, verifyNativeProof: options.verifyNativeProof }
  return { ...createJournal(context), ...createCommands(context), ...createReplay(context),
    ...createTransfers(context), ...createNativeBridge(context) }
}

module.exports = { createLifecycleStorage }
