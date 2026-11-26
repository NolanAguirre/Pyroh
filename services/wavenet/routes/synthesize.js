const createRequest = require('../request')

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
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(body.text)) {
      return res.status(400).json({ error: 'text must contain valid Unicode' })
    }
    const speed = body.speed === undefined ? 1 : body.speed
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
      return res.status(400).json({ error: 'speed must be a number from 0.5 to 2' })
    }
    const request = createRequest(req, res)
    try {
      const audio = await engine.synthesize({ text: body.text, voice: body.voice, speed }, request.signal)
      if (request.signal.aborted) return
      return res.type('audio/wav').send(audio)
    } catch (error) {
      if (request.signal.aborted) return
      const status = [502, 503, 504].includes(error.status) ? error.status : 502
      if (status === 503) res.set('Retry-After', '1')
      return res.status(status).json({ error: error.status ? error.message : 'WaveNet provider failed' })
    } finally {
      request.release()
    }
  }
  return synthesize
}

module.exports = createSynthesize
