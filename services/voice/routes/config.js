const config = require('../config')

const voiceConfig = (req, res) => {
  res.set('Cache-Control', 'no-store')
  return res.json({ speechAvailable: config.speechAvailable, ttsAvailable: config.ttsAvailable, wavenetAvailable: config.wavenetAvailable })
}

module.exports = voiceConfig
