const express = require('express')
const config = require('../config')
const { transcribe } = require('../providers/openaiTranscription')
const { recordTranscription } = require('../usageStore')

const createTranscriptionsRoute = () => {
  const TRANSCRIPTION_TIMEOUT_MS = 120000
  const AUDIO_TYPES = new Map([
    ['audio/webm', { type: 'audio/webm', extension: 'webm' }],
    ['audio/mp4', { type: 'audio/mp4', extension: 'mp4' }],
    ['audio/m4a', { type: 'audio/mp4', extension: 'm4a' }],
    ['audio/x-m4a', { type: 'audio/mp4', extension: 'm4a' }],
    ['audio/ogg', { type: 'audio/ogg', extension: 'ogg' }],
    ['application/ogg', { type: 'audio/ogg', extension: 'ogg' }],
    ['audio/wav', { type: 'audio/wav', extension: 'wav' }],
    ['audio/wave', { type: 'audio/wav', extension: 'wav' }],
    ['audio/x-wav', { type: 'audio/wav', extension: 'wav' }],
    ['audio/vnd.wave', { type: 'audio/wav', extension: 'wav' }],
    ['audio/mpeg', { type: 'audio/mpeg', extension: 'mp3' }],
    ['audio/mp3', { type: 'audio/mpeg', extension: 'mp3' }],
  ])

  const audioType = req => AUDIO_TYPES.get((req.get('Content-Type') || '').split(';', 1)[0].trim().toLowerCase())

  // Check container signatures here. OpenAI validates the complete audio stream.
  const hasAudioHeader = (body, type) => {
    if (body.length < 12) return false
    if (type === 'audio/webm') return body.readUInt32BE(0) === 0x1a45dfa3
    if (type === 'audio/mp4') return body.toString('ascii', 4, 8) === 'ftyp'
    if (type === 'audio/ogg') return body.toString('ascii', 0, 4) === 'OggS'
    if (type === 'audio/wav') return body.toString('ascii', 0, 4) === 'RIFF' && body.toString('ascii', 8, 12) === 'WAVE'
    if (type === 'audio/mpeg') return body.toString('ascii', 0, 3) === 'ID3' || (body[0] === 0xff && (body[1] & 0xe0) === 0xe0)
    return false
  }

  const validateRequest = (req, res, next) => {
    if (!config.speechAvailable) {
      return res.status(503).json({ error: 'Dictation is unavailable. Enable VOICE_ENABLED=true and configure OPENAI_API_KEY for services/voice, then restart the service' })
    }
    if (!audioType(req)) {
      return res.status(415).json({ error: 'Send recorded audio with a supported Content-Type: audio/webm, audio/mp4, audio/ogg, audio/wav, or audio/mpeg' })
    }
    return next()
  }

  const transcriptionRoute = async (req, res) => {
    const format = audioType(req)
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: 'Recorded audio is required and must not be empty' })
    }
    if (!hasAudioHeader(req.body, format.type)) {
      return res.status(400).json({ error: 'The recording is malformed or does not match its Content-Type' })
    }
    if (req.aborted || res.destroyed) return

    const controller = new AbortController()
    let timedOut = false
    const abortDisconnected = () => {
      if (!res.writableEnded) controller.abort()
    }
    // IncomingMessage close also fires after a normal upload. Only abort on an
    // aborted request or an unfinished response closing.
    req.once('aborted', abortDisconnected)
    res.once('close', abortDisconnected)
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, TRANSCRIPTION_TIMEOUT_MS)
    timeout.unref()

    try {
      const { ok, status, transcript, quotaExceeded, modelNotFound } = await transcribe({
        audio: req.body,
        format,
        model: config.transcriptionModel,
        apiKey: config.openaiApiKey,
        signal: controller.signal,
      })
      if (transcript) {
        try { await recordTranscription(config.transcriptionModel, transcript) }
        catch { process.stderr.write('Voice usage record could not be saved\n') }
      }
      if (req.aborted || res.destroyed) return
      if (timedOut) return res.status(504).json({ error: 'Transcription timed out. Try a shorter recording' })
      if (!ok) {
        if (status === 401) {
          return res.status(503).json({ error: 'OpenAI rejected the transcription API key. Update OPENAI_API_KEY for services/voice and restart the service' })
        }
        if (status === 403) {
          return res.status(503).json({ error: 'OpenAI denied transcription access. Check the API key permissions and transcription model access' })
        }
        if (status === 429) {
          return res.status(429).json({ error: quotaExceeded
            ? 'OpenAI transcription quota is exhausted. Check billing and usage limits for the API key project'
            : 'OpenAI transcription is rate limited. Try again shortly',
          })
        }
        if (status === 404 || modelNotFound) {
          return res.status(503).json({ error: 'The transcription model is unavailable. Check VOICE_TRANSCRIPTION_MODEL and model access for services/voice' })
        }
        if (status === 413) return res.status(413).json({ error: 'OpenAI rejected the recording size. Try a shorter recording' })
        if (status === 400 || status === 422) {
          return res.status(400).json({ error: 'OpenAI could not transcribe this recording. Record it again and check that VOICE_TRANSCRIPTION_MODEL supports file transcription' })
        }
        return res.status(502).json({ error: 'OpenAI transcription is unavailable. Try again shortly' })
      }
      if (!transcript) {
        return res.status(502).json({ error: 'OpenAI returned an invalid transcription response' })
      }
      clearTimeout(timeout)
      return res.json({ text: transcript.text })
    } catch {
      if (req.aborted || res.destroyed) return
      return res.status(timedOut ? 504 : 502).json({ error: timedOut
        ? 'Transcription timed out. Try a shorter recording'
        : 'Could not reach OpenAI transcription. Try again shortly',
      })
    } finally {
      clearTimeout(timeout)
      req.removeListener('aborted', abortDisconnected)
      res.removeListener('close', abortDisconnected)
    }
  }

  const bodyError = (err, req, res, _next) => {
    if (req.aborted || res.destroyed) return
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Recording exceeds the 24 MiB limit. Try a shorter recording' })
    if (err.type === 'encoding.unsupported') return res.status(415).json({ error: 'Send recorded audio without Content-Encoding compression' })
    return res.status(400).json({ error: 'Could not read the recording. Send a complete raw audio body' })
  }

  return { handlers: [validateRequest, express.raw({ type: () => true, limit: '24mb', inflate: false }), transcriptionRoute, bodyError] }
}

module.exports = createTranscriptionsRoute().handlers
