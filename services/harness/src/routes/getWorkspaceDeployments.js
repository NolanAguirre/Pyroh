const { getWorkspaceDeployments } = require('../store/workspaceDeployments')

module.exports = async (req, res) => {
  res.set('Cache-Control', 'private, no-store')
  res.json(await getWorkspaceDeployments(req.params.id))
}
