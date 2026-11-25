const config = require('../config')
const catalog = require('../voices.json')

const createVoices = engine => {
  const voices = (req, res) => {
    res.set('Cache-Control', 'no-store')
    engine.start()
    return res.json({ available: engine.status().ready, defaultVoice: config.defaultVoice, voices: catalog })
  }
  return voices
}

module.exports = createVoices
