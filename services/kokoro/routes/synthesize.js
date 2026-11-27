// The public voice route caches WAVs by processed text and effective model, voice, speed and format.
// These values change the audio, and aligned requests bypass that cache to generate timing and source offsets.
const config = require('../config')
const voices = require('../voices.json')

const createSynthesize = engine => {
  const synthesize = async (req, res) => {
    res.set('Cache-Control', 'no-store')
    if (!req.is('application/json')) return res.status(415).json({ error: 'Send application/json' })
    const body = req.body
    if (!body || Array.isArray(body) || typeof body.text !== 'string' || !body.text.trim()) {
      return res.status(400).json({ error: 'text must be a nonempty string' })
    }
    if (body.text.length > 4000 || Buffer.byteLength(body.text, 'utf8') > 16000) {
      return res.status(413).json({ error: 'text exceeds 4000 UTF-16 code units or 16000 UTF-8 bytes' })
    }
    const voice = body.voice === undefined || body.voice === '' ? config.defaultVoice : body.voice
    if (!voices.some(item => item.id === voice)) return res.status(400).json({ error: 'Select a Kokoro voice from /voices' })
    const speed = body.speed === undefined ? 1 : body.speed
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
      return res.status(400).json({ error: 'speed must be a number from 0.5 to 2' })
    }
    if (req.aborted || res.destroyed) return
    try {
      // Disconnects leave the durable job to finish or expire at its deadline.
      const audio = await engine.synthesize({ text: body.text, voice, speed })
      if (req.aborted || res.destroyed) return
      return res.type('audio/wav').send(audio)
    } catch (error) {
      if (req.aborted || res.destroyed) return
      const status = [413, 502, 503, 504].includes(error.status) ? error.status : 502
      if (status === 503) res.set('Retry-After', '5')
      return res.status(status).json({ error: error.status ? error.message : 'Kokoro synthesis failed' })
    }
  }
  return synthesize
}

module.exports = createSynthesize
