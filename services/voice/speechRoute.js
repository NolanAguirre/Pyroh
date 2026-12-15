// WAVs are cached after provider selection, hashing processed text and effective settings because they change the audio.
// Aligned responses reuse sentence WAVs and rebuild timing and source offsets for each request.
const express = require('express')
const { parsePitch, parsePronunciationDictionary, dictionaryError, applyPronunciation } = require('../wavenet/pronunciation')
const config = require('./config')
const sanitizeSpeechText = require('./sanitizeSpeechText')
const alignedSpeech = require('./alignedSpeech')
const speechPage = require('./speechPage')

const maxActiveRequests = 1
let activeRequests = 0

const speechOptions = (tts, body, text, segmented) => {
  const options = {}
  if (tts.supportsPitch) {
    options.pitch = body.pitch === undefined ? 0 : parsePitch(body.pitch)
    if (options.pitch === null) throw Object.assign(new Error('pitch must be a number from -20 to 20'), { status: 400 })
  }
  if (tts.supportsPronunciation) {
    const dictionary = body.pronunciationDictionary === undefined ? [] : parsePronunciationDictionary(body.pronunciationDictionary)
    if (dictionary === null) throw Object.assign(new Error(dictionaryError), { status: 400 })
    // Aligned speech checks the combined length after sentence and table processing.
    if (!segmented && Buffer.byteLength(applyPronunciation(text, dictionary), 'utf8') > 64000) {
      throw Object.assign(new Error('Pronunciation replacements exceed the 64000-byte speech limit. Use shorter text or replacements'), { status: 413 })
    }
    options.pronunciationDictionary = dictionary
  }
  return options
}

const createSpeechRoute = ({ tts, provider, aligned = false }) => {

  const validateRequest = (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (!req.is('application/json')) return res.status(415).json({ error: 'Send application/json with a text field' })
    return next()
  }

  const speechRoute = async (req, res) => {
    if (!req.body || Array.isArray(req.body) || typeof req.body.text !== 'string' || !req.body.text.trim()) {
      return res.status(400).json({ error: 'text must be a nonempty string' })
    }
    const selection = tts.select(provider ?? req.body.provider)
    if (selection.error) return res.status(400).json({ error: selection.error })
    const paged = aligned && req.body.cursor !== undefined
    if (paged && (req.body.text.length > 1000000 || Buffer.byteLength(req.body.text, 'utf8') > 4000000)) {
      return res.status(413).json({ error: 'text exceeds the limit of 1000000 UTF-16 code units or 4000000 UTF-8 bytes' })
    }
    if (!paged && (req.body.text.length > 4000 || Buffer.byteLength(req.body.text, 'utf8') > 16000)) {
      return res.status(413).json({ error: 'text exceeds the limit of 4000 UTF-16 code units or 16000 UTF-8 bytes' })
    }
    let source = await sanitizeSpeechText(req.body.text, true)
    let nextCursor = null
    if (paged) {
      try {
        const page = speechPage(source, req.body.cursor)
        source = page.source
        nextCursor = page.nextCursor
      } catch (error) {
        return res.status(error.status || 400).json({ error: error.message })
      }
    }
    const text = source.text
    const segmented = aligned || source.sentenceRanges.length > 0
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
      const result = await selection.execute(controller.signal, (engine, signal) => {
        const options = speechOptions(engine, req.body, text, segmented)
        if (segmented) return alignedSpeech({ source, tts: engine, signal, speed, voice, speakerId, options })
        return engine.synthesize(text, signal, speed, voice, speakerId, options)
      })
      clearTimeout(timer)
      if (timedOut || req.aborted || res.destroyed) return
      if (segmented) {
        if (!aligned) {
          res.set('Content-Type', 'audio/wav')
          return res.status(200).send(Buffer.from(result.audio, 'base64'))
        }
        return res.status(200).json({ ...result, ...(paged ? { nextCursor } : {}) })
      }
      res.set('Content-Type', 'audio/wav')
      return res.status(200).send(result)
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
    if (err.type === 'entity.too.large') return res.status(413).json({ error: `JSON body exceeds the ${aligned ? '8 MiB' : '32 KiB'} limit` })
    if (err.status === 415) return res.status(415).json({ error: 'Send uncompressed UTF-8 application/json' })
    return res.status(400).json({ error: 'Send valid JSON with a nonempty text string' })
  }

  return { handlers: [validateRequest, express.json({ limit: aligned ? '8mb' : '32kb', inflate: false }), speechRoute, bodyError] }
}

module.exports = createSpeechRoute
