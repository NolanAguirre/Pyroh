const { readPeers } = require('../server/remotes')
const { services } = require('../distributed/runtime')
const { adminRoute, badRequest } = require('../distributed/admin/request')
const { publicConfiguration } = require('../distributed/admin/configuration')

module.exports = adminRoute([], (req, res) => {
  const matches = readPeers().mappings.filter(mapping => mapping.enabled && mapping.targetAlias === req.params.alias)
  if (!matches.length) return badRequest(res, 'unknown_export')
  if (matches.length !== 1) return badRequest(res, 'ambiguous_export')
  services().identities.disableWorkspaceMapping(matches[0].id)
  return res.json(publicConfiguration())
})
