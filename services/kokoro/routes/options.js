const { maxJsonBytes, maxTextUtf16Units, maxTextUtf8Bytes, minSpeed, maxSpeed, maxAudioBytes } = require('../config')
const voices = require('../voices.json')

const limits = { maxJsonBytes, maxTextUtf16Units, maxTextUtf8Bytes, minSpeed, maxSpeed, maxAudioBytes }

const options = (req, res) => {
  res.set('Cache-Control', 'no-store')
  return res.json({ voices, limits })
}

module.exports = options
