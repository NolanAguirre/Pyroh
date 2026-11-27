const express = require('express')
const { parsePitch, parsePronunciationDictionary, dictionaryError, applyPronunciation } = require('../wavenet/pronunciation')
const config = require('./config')
const sanitizeSpeechText = require('./sanitizeSpeechText')
const speechCache = require('./speechCache')
const alignedSpeech = require('./alignedSpeech')

const maxActiveRequests = 1
let activeRequests = 0

const createSpeechRoute = ({ tts, available = config.ttsAvailable, wavenet = false, aligned = false }) => {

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
    const source = await sanitizeSpeechText(req.body.text, aligned)
    const text = aligned ? source.text : source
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
    const pitch = req.body.pitch === undefined ? 0 : parsePitch(req.body.pitch)
    const pronunciationDictionary = req.body.pronunciationDictionary === undefined ? [] : parsePronunciationDictionary(req.body.pronunciationDictionary)
    if (wavenet && pitch === null) return res.status(400).json({ error: 'pitch must be a number from -20 to 20' })
    if (wavenet && pronunciationDictionary === null) return res.status(400).json({ error: dictionaryError })
    // Match WaveNet's final text without sending replacements through its dictionary twice.
    const spokenText = wavenet ? applyPronunciation(text, pronunciationDictionary) : text
    if (wavenet && Buffer.byteLength(spokenText, 'utf8') > 64000) {
      return res.status(413).json({ error: 'Pronunciation replacements exceed the 64000-byte speech limit. Use shorter text or replacements' })
    }
    if (req.aborted || res.destroyed) return
    // Text alone identifies a recording across providers, fallbacks, and voice settings.
    // Aligned responses bypass the legacy text-only cache, including provider fallbacks.
    const cacheKey = aligned ? null : speechCache.keyFor(spokenText)
    const cachedAudio = aligned ? null : await speechCache.read(cacheKey)
    if (req.aborted || res.destroyed) return
    if (cachedAudio) {
      res.set('Content-Type', 'audio/wav')
      return res.status(200).send(cachedAudio)
    }
    if (!available) return res.status(503).json({ error: 'Text to speech is disabled. Set TTS_ENABLED to true and start Kokoro or Piper' })
    if (req.aborted || res.destroyed) return
    if (activeRequests >= maxActiveRequests) {
      res.set('Retry-After', '1')
      return res.status(503).json({ error: 'Speech requests are busy. Try again shortly' })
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
        res.status(504).json({ error: 'Speech synthesis timed out. Try shorter text' })
      }
    }, config.ttsTimeoutMs)

    try {
      if (aligned) {
        const result = await alignedSpeech({
          source, tts, signal: controller.signal, speed, voice, speakerId,
          options: wavenet ? { pitch, pronunciationDictionary } : undefined,
        })
        if (timedOut || req.aborted || res.destroyed) return
        return res.status(200).json(result)
      }
      const audio = await tts.synthesize(text, controller.signal, speed, voice, speakerId, wavenet ? { pitch, pronunciationDictionary } : undefined)
      clearTimeout(timer)
      await speechCache.write(cacheKey, audio)
      if (timedOut || req.aborted || res.destroyed) return
      res.set('Content-Type', 'audio/wav')
      return res.status(200).send(audio)
    } catch (err) {
      if (timedOut || req.aborted || res.destroyed) return
      const status = [400, 413, 415, 422, 429, 502, 503, 504].includes(err.status) ? err.status : 502
      const error = [400, 413, 415, 422, 429, 502, 503, 504].includes(err.status) ? err.message : 'Could not read audio from the speech engine'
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

module.exports = createSpeechRoute
