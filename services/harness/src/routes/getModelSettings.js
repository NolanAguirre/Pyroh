const { getModelSettings, requestWorkspace } = require('../store/modelSettings')

const getSettings = (req, res) => {
  res.set('Cache-Control', 'no-store').json(getModelSettings({ workspace: requestWorkspace(req) }))
}

module.exports = getSettings
