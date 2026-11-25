const express = require('express')
const config = require('../config')
const createPiper = require('../providers/piper')

const createSpeechRoute = () => {
  const piper = createPiper({ url: config.piperUrl })
  let busy = false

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
    const speed = req.body.speed === undefined ? 1 : req.body.speed
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
      return res.status(400).json({ error: 'speed must be a number from 0.5 to 2' })
    }
    if (!config.ttsAvailable) return res.status(503).json({ error: 'Text to speech is disabled. Set TTS_ENABLED to true and start Piper' })
    if (req.aborted || res.destroyed) return
    if (busy) {
      res.set('Retry-After', '1')
      return res.status(503).json({ error: 'Local Piper engine is busy. Try again shortly' })
    }

    busy = true
    const controller = new AbortController()
    let timedOut = false
    const disconnect = () => controller.abort()
    req.once('aborted', disconnect)
    res.once('close', disconnect)
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, config.ttsTimeoutMs)

    try {
      const audio = await piper.synthesize(req.body.text, controller.signal, speed)
      if (req.aborted || res.destroyed) return
      res.set('Content-Type', 'audio/wav')
      return res.status(200).send(audio)
    } catch (err) {
      if (req.aborted || res.destroyed) return
      if (timedOut) return res.status(504).json({ error: 'Local Piper synthesis timed out. Try shorter text' })
      const status = [502, 503].includes(err.status) ? err.status : 502
      const error = [502, 503].includes(err.status) ? err.message : 'Could not read audio from the local Piper engine'
      return res.status(status).json({ error })
    } finally {
      clearTimeout(timer)
      req.removeListener('aborted', disconnect)
      res.removeListener('close', disconnect)
      controller.abort()
      busy = false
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
