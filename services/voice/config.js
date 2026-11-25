const HOST = process.env.HOST
const PORT = process.env.PORT
const VOICE_ENABLED = process.env.VOICE_ENABLED
const OPENAI_API_KEY = process.env.OPENAI_API_KEY
const VOICE_TRANSCRIPTION_MODEL = process.env.VOICE_TRANSCRIPTION_MODEL
const TTS_ENABLED = process.env.TTS_ENABLED
const PIPER_PORT = process.env.PIPER_PORT
const PIPER_VOICE = process.env.PIPER_VOICE
const TTS_TIMEOUT_MS = process.env.TTS_TIMEOUT_MS

const port = Number(PORT)
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535')
}

const piperPort = Number(PIPER_PORT || 5000)
if (!Number.isSafeInteger(piperPort) || piperPort < 1 || piperPort > 65535) {
  throw new Error('PIPER_PORT must be an integer between 1 and 65535')
}

const ttsTimeoutMs = Number(TTS_TIMEOUT_MS || 30000)
if (!Number.isSafeInteger(ttsTimeoutMs) || ttsTimeoutMs < 1000 || ttsTimeoutMs > 120000) {
  throw new Error('TTS_TIMEOUT_MS must be an integer between 1000 and 120000')
}

module.exports = {
  host: HOST || 'localhost',
  port,
  speechAvailable: VOICE_ENABLED === 'true' && Boolean((OPENAI_API_KEY || '').trim()),
  openaiApiKey: (OPENAI_API_KEY || '').trim(),
  transcriptionModel: (VOICE_TRANSCRIPTION_MODEL || '').trim() || 'gpt-transcribe',
  ttsAvailable: TTS_ENABLED === 'true',
  piperUrl: `http://127.0.0.1:${piperPort}/synthesize`,
  piperVoice: (PIPER_VOICE || '').trim(),
  ttsTimeoutMs,
}
