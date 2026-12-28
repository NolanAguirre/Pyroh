const { readPeers, exportWorkspace } = require('../server/remotes')
const { loadWorkspace, ensureDistributedWorkspace } = require('../store/workspaceStore')
const { writeDir } = require('../config')
const { adminRoute, badRequest } = require('../distributed/admin/request')
const { activePeer, workspaceRoot, publicConfiguration } = require('../distributed/admin/configuration')

const fields = ['alias', 'peerId', 'remoteWorkspaceId', 'localWorkspaceId', 'operations', 'actions', 'allowPrivateContent']

const register = adminRoute(['registerOnly', 'localWorkspaceId'], (req, res) => {
  const { localWorkspaceId } = req.body
  const workspace = loadWorkspace(localWorkspaceId, writeDir)
  if (workspace?.id !== localWorkspaceId || !require('../harness/delegation').eligibleWorkspace(workspace)) {
    return badRequest(res, 'workspace_denied')
  }
  const { distributedIdentity } = ensureDistributedWorkspace(localWorkspaceId, writeDir)
  return res.json({ ...publicConfiguration(), registeredWorkspace: { localWorkspaceId, workspaceId: distributedIdentity.workspaceId } })
})

const saveExport = adminRoute(fields, (req, res) => {
  const { alias, peerId, remoteWorkspaceId, localWorkspaceId, operations, actions, allowPrivateContent } = req.body
  const current = readPeers()
  if (!activePeer(current, peerId)) return badRequest(res, 'untrusted_peer')
  // DELETE addresses a single export by alias, even across issuer workspaces.
  for (const mapping of current.mappings) {
    if (mapping.targetAlias !== alias) continue
    const sameIssuer = mapping.peerId === peerId && mapping.remoteWorkspaceId === remoteWorkspaceId
    if (sameIssuer ? mapping.localWorkspaceId !== localWorkspaceId : mapping.enabled) {
      return badRequest(res, 'export_alias_conflict')
    }
  }
  exportWorkspace({
    mapping: { peerId, remoteWorkspaceId, targetAlias: alias, localWorkspaceId, enabled: true, operations, allowPrivateContent },
    actions,
    allowedRoot: workspaceRoot(localWorkspaceId),
  })
  return res.json(publicConfiguration())
})

module.exports = (req, res) => req.body && Object.hasOwn(req.body, 'registerOnly')
  ? register(req, res)
  : saveExport(req, res)
