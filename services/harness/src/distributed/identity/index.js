const { createIdentityState } = require('./state')
const { createEntities } = require('./entities')
const { createTrust } = require('./trust')
const { createAuthorization } = require('./authorization')
const { createSigningKeys } = require('./signingKeys')
const { createOwnershipAuthorization } = require('./handoff')
const { publicLifecycleMetadata } = require('./publicMetadata')

// Optional trusted local ownership adapters, never wire configuration:
// withCommittedOwnership({ sessionId }, consume) holds card03's canonical fence
// around consume(committedState | null). getNegotiated({ auth, peerId }) resolves
// card08's authenticated exchange and returns { protocol, capabilities }.
// authenticateLocal(auth) validates local administration and returns { peerId }.
// All are synchronous and must not reenter identity APIs. Missing adapters deny
// the relevant ownership operation. Their presence never advertises capability.
const createIdentityService = (options = {}) => {
  const config = require('../../config')
  const settings = { writeDir: options.writeDir || config.writeDir, anchorDir: options.anchorDir || config.distributedIdentityAnchorDir,
    ownership: options.ownership }
  const state = createIdentityState(settings)
  return { installation: state.installation, reenrollClone: state.reenrollClone,
    ...createEntities(state, settings), ...createTrust(state, settings), ...createAuthorization(state, settings),
    ...createSigningKeys(state), ...createOwnershipAuthorization(state, settings) }
}

module.exports = { createIdentityService, publicLifecycleMetadata }
