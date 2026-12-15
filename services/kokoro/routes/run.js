const { maxTextUtf16Units, maxTextUtf8Bytes, minSpeed, maxSpeed } = require('../config')
const voices = require('../voices.json')

const createRun = engine => {
  const run = async (req, res) => {
    res.set('Cache-Control', 'no-store')
    if (!req.is('application/json')) return res.status(415).json({ error: 'Send application/json' })
    const body = req.body
    if (!body || Array.isArray(body) || typeof body.text !== 'string' || !body.text.trim()) {
      return res.status(400).json({ error: 'text must be a nonempty string' })
    }
    if (Object.keys(body).some(key => !['text', 'voice', 'speed'].includes(key))) {
      return res.status(400).json({ error: 'Only text, voice and speed are accepted' })
    }
    const { text, voice, speed } = body
    if (!voices.some(item => item.id === voice)) return res.status(400).json({ error: 'Select a Kokoro voice from /options' })
    if (!Number.isFinite(speed) || speed < minSpeed || speed > maxSpeed) {
      return res.status(400).json({ error: `speed must be a number from ${minSpeed} to ${maxSpeed}` })
    }
    if (text.length > maxTextUtf16Units || Buffer.byteLength(text, 'utf8') > maxTextUtf8Bytes) {
      return res.status(413).json({ error: `text exceeds ${maxTextUtf16Units} UTF-16 code units or ${maxTextUtf8Bytes} UTF-8 bytes` })
    }
    if (req.aborted || res.destroyed) return
    try {
      // Disconnects leave the durable job to finish or expire at its deadline.
      const audio = await engine.synthesize({ text, voice, speed })
      if (req.aborted || res.destroyed) return
      return res.type('audio/wav').send(audio)
    } catch (error) {
      if (req.aborted || res.destroyed) return
      const status = [413, 502, 503, 504].includes(error.status) ? error.status : 502
      if (status === 503) res.set('Retry-After', '5')
      return res.status(status).json({ error: error.status ? error.message : 'Kokoro synthesis failed' })
    }
  }
  return run
}

module.exports = createRun
