const { readPeers, configureTarget } = require('../server/remotes')
const { adminRoute, badRequest } = require('../distributed/admin/request')
const { activePeer, workspaceRoot, publicConfiguration } = require('../distributed/admin/configuration')

const fields = ['alias', 'peerId', 'workspaceId', 'workspaceAlias', 'localWorkspaceId', 'operations', 'enabled']

module.exports = adminRoute(fields, (req, res) => {
  const { alias, peerId, workspaceId, workspaceAlias, localWorkspaceId, operations, enabled } = req.body
  const current = readPeers()
  if (!activePeer(current, peerId)) return badRequest(res, 'untrusted_peer')
  const previous = current.targets.find(target => target.alias === alias && target.localWorkspaceId === localWorkspaceId)
  if (previous && (previous.peerId !== peerId || previous.workspaceId !== workspaceId || previous.workspaceAlias !== workspaceAlias)) {
    return badRequest(res, 'target_alias_conflict')
  }
  workspaceRoot(localWorkspaceId)
  configureTarget({ alias, peerId, workspaceId, workspaceAlias, localWorkspaceId, operations, enabled })
  return res.json(publicConfiguration())
})
