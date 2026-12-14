const settings = require('../store/visionModeSettings')

const getVisionModeSettings = (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ settings: settings.read(), defaults: settings.defaults(), limits: settings.limits })
}

module.exports = getVisionModeSettings
