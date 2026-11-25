const { patchModelSettings, requestWorkspace } = require('../store/modelSettings')

const patchSettings = (req, res) => {
  res.set('Cache-Control', 'no-store').json(patchModelSettings(req.body, { workspace: requestWorkspace(req) }))
}

module.exports = patchSettings
