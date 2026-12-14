const settings = require('../store/visionModeSettings')

const saveVisionModeSettings = (req, res) => {
  res.json({ settings: settings.save(req.body) })
}

module.exports = saveVisionModeSettings
