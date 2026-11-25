const config = require('../config')
const catalog = require('../voices.json')

const createVoices = engine => {
  const voices = async (req, res) => {
    res.set('Cache-Control', 'no-store')
    return res.json({ available: (await engine.status()).ready, defaultVoice: config.defaultVoice, voices: catalog })
  }
  return voices
}

module.exports = createVoices
