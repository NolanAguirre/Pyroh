const { createIdentityState } = require('./state')
const { createEntities } = require('./entities')
const { createTrust } = require('./trust')
const { createAuthorization } = require('./authorization')
const { publicLifecycleMetadata } = require('./publicMetadata')

const createIdentityService = (options = {}) => {
  const config = require('../../config')
  const settings = { writeDir: options.writeDir || config.writeDir, anchorDir: options.anchorDir || config.distributedIdentityAnchorDir }
  const state = createIdentityState(settings)
  return { installation: state.installation, reenrollClone: state.reenrollClone,
    ...createEntities(state), ...createTrust(state, settings), ...createAuthorization(state, settings) }
}

module.exports = { createIdentityService, publicLifecycleMetadata }
