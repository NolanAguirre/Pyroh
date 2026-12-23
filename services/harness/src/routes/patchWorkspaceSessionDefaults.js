const config = require('../config')
const { patchWorkspaceSessionDefaults } = require('../store/sessionDefaults')

const patchDefaults = (req, res) => {
  res.set('Cache-Control', 'no-store').json(patchWorkspaceSessionDefaults(req.params.id, req.body, config.writeDir))
}

module.exports = patchDefaults
