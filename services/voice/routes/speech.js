const express = require('express')
const config = require('../config')
const createKokoro = require('../providers/kokoro')
const sanitizeSpeechText = require('../sanitizeSpeechText')

const createSpeechRoute = () => {
  const kokoro = createKokoro({ url: config.kokoroUrl, defaultVoice: config.kokoroVoice })
  const maxActiveRequests = 1
  let activeRequests = 0

  const validateRequest = (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (!req.is('application/json')) return res.status(415).json({ error: 'Send application/json with a text field' })
    return next()
  }

  const speechRoute = async (req, res) => {
    if (!req.body || Array.isArray(req.body) || typeof req.body.text !== 'string' || !req.body.text.trim()) {
      return res.status(400).json({ error: 'text must be a nonempty string' })
    }
    if (req.body.text.length > 4000 || Buffer.byteLength(req.body.text, 'utf8') > 16000) {
      return res.status(413).json({ error: 'text exceeds the limit of 4000 UTF-16 code units or 16000 UTF-8 bytes' })
    }
    const text = sanitizeSpeechText(req.body.text)
    if (!text.trim()) {
      return res.status(400).json({ error: 'text must be a nonempty string' })
    }
    const speed = req.body.speed === undefined ? 1 : req.body.speed
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
      return res.status(400).json({ error: 'speed must be a number from 0.5 to 2' })
    }
    const voice = req.body.voice === undefined ? '' : req.body.voice
    const speakerId = req.body.speakerId === undefined ? '' : req.body.speakerId
    if (typeof voice !== 'string' || !/^[a-zA-Z0-9_-]{0,128}$/.test(voice)) {
      return res.status(400).json({ error: 'voice must be an installed voice ID or an empty string' })
    }
    if (speakerId !== '' && (!Number.isSafeInteger(speakerId) || speakerId < 0)) {
      return res.status(400).json({ error: 'speakerId must be a nonnegative integer or an empty string' })
    }
    if (!config.ttsAvailable) return res.status(503).json({ error: 'Text to speech is disabled. Set TTS_ENABLED to true and start Kokoro' })
    if (req.aborted || res.destroyed) return
    if (activeRequests >= maxActiveRequests) {
      res.set('Retry-After', '1')
      return res.status(503).json({ error: 'Local Kokoro engine is busy. Try again shortly' })
    }

    activeRequests += 1
    const controller = new AbortController()
    let timedOut = false
    const abort = () => controller.abort()
    req.once('aborted', abort)
    res.once('close', abort)
    // Kokoro retains its inference slot until work completes after a disconnect.
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
      if (!req.aborted && !res.destroyed) {
        res.status(504).json({ error: 'Local Kokoro synthesis timed out. Try shorter text' })
      }
    }, config.ttsTimeoutMs)

    try {
      const audio = await kokoro.synthesize(text, controller.signal, speed, voice)
      if (timedOut || req.aborted || res.destroyed) return
      res.set('Content-Type', 'audio/wav')
      return res.status(200).send(audio)
    } catch (err) {
      if (timedOut || req.aborted || res.destroyed) return
      const status = [400, 429, 502, 503, 504].includes(err.status) ? err.status : 502
      const error = [400, 429, 502, 503, 504].includes(err.status) ? err.message : 'Could not read audio from the local Kokoro engine'
      if (err.retryAfter) res.set('Retry-After', err.retryAfter)
      return res.status(status).json({ error })
    } finally {
      clearTimeout(timer)
      req.off('aborted', abort)
      res.off('close', abort)
      controller.abort()
      activeRequests -= 1
    }
  }

  const bodyError = (err, req, res, next) => {
    if (req.aborted || res.destroyed) return
    if (res.headersSent) return next(err)
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'JSON body exceeds the 32 KiB limit' })
    if (err.status === 415) return res.status(415).json({ error: 'Send uncompressed UTF-8 application/json' })
    return res.status(400).json({ error: 'Send valid JSON with a nonempty text string' })
  }

  return { handlers: [validateRequest, express.json({ limit: '32kb', inflate: false }), speechRoute, bodyError] }
}

module.exports = createSpeechRoute().handlers
