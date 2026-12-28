const config = require('../../config')
const { readPeers } = require('../../server/remotes')
const { localRoot } = require('../identity/access')
const { services } = require('../runtime')
const { operations, actions } = require('./request')

// The remotes hooks bootstrap a workspace identity. Check the binding and
// resolve the root from the local store before either hook can write.
const workspaceRoot = localWorkspaceId => localRoot(localWorkspaceId, config.writeDir)
const activePeer = (configuration, peerId) => configuration.peers.some(peer => peer.peerId === peerId && peer.enabled)

const publicConfiguration = () => {
  const { peerId, peers, mappings, targets } = readPeers()
  const workspaceIds = new Map()
  const workspaceId = localId => {
    if (!workspaceIds.has(localId)) {
      const entity = services().identities.findEntity({ kind: 'workspace', localId })
      workspaceIds.set(localId, entity?.distributedId ?? null)
    }
    return workspaceIds.get(localId)
  }
  return {
    peerId,
    peers: peers.map(peer => ({
      peerId: peer.peerId, endpoint: peer.endpoint, enabled: peer.enabled,
      revision: peer.revision, enrolledAt: peer.enrolledAt, updatedAt: peer.updatedAt,
    })),
    workspaces: mappings.map(mapping => ({
      alias: mapping.targetAlias, peerId: mapping.peerId, remoteWorkspaceId: mapping.remoteWorkspaceId,
      localWorkspaceId: mapping.localWorkspaceId, workspaceId: workspaceId(mapping.localWorkspaceId),
      enabled: mapping.enabled, allowPrivateContent: mapping.allowPrivateContent,
      operations: mapping.operations.filter(value => operations.includes(value)),
      actions: mapping.actions.filter(value => actions.includes(value)),
    })),
    targets: targets.map(target => ({
      alias: target.alias, peerId: target.peerId, workspaceId: target.workspaceId,
      workspaceAlias: target.workspaceAlias, localWorkspaceId: target.localWorkspaceId,
      operations: target.operations.filter(value => operations.includes(value)), enabled: target.enabled,
    })),
  }
}

module.exports = { activePeer, workspaceRoot, publicConfiguration }
