const config = require('../config')
const createRequest = require('../request')

const createVoices = engine => {
  const voices = async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const request = createRequest(req, res)
    try {
      const catalog = await engine.voices(request.signal)
      if (request.signal.aborted) return
      return res.json(catalog)
    } catch (error) {
      if (request.signal.aborted) return
      const status = [502, 503, 504].includes(error.status) ? error.status : 502
      if (status === 503) res.set('Retry-After', '1')
      return res.status(status).json({ available: false, defaultVoice: config.defaultVoice, voices: [], error: error.status ? error.message : 'WaveNet provider failed' })
    } finally {
      request.release()
    }
  }
  return voices
}

module.exports = createVoices
