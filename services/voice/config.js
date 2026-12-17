const HOST = process.env.HOST
const PORT = process.env.PORT
const HTTPS_PORT = process.env.HTTPS_PORT
const VOICE_ENABLED = process.env.VOICE_ENABLED
const OPENAI_API_KEY = process.env.OPENAI_API_KEY
const VOICE_TRANSCRIPTION_MODEL = process.env.VOICE_TRANSCRIPTION_MODEL
const TTS_ENABLED = process.env.TTS_ENABLED
const TTS_PROVIDER = process.env.TTS_PROVIDER
const TTS_FALLBACKS = process.env.TTS_FALLBACKS
const OPENAI_TTS_MODEL = process.env.OPENAI_TTS_MODEL
const OPENAI_TTS_VOICE = process.env.OPENAI_TTS_VOICE
const WAVENET_ENABLED = process.env.WAVENET_ENABLED
const WAVENET_URL = process.env.WAVENET_URL
const WAVENET_TIMEOUT_MS = process.env.WAVENET_TIMEOUT_MS
const KOKORO_URL = process.env.KOKORO_URL
const KOKORO_VOICE = process.env.KOKORO_VOICE
const PIPER_PORT = process.env.PIPER_PORT
const PIPER_VOICE = process.env.PIPER_VOICE
const TTS_TIMEOUT_MS = process.env.TTS_TIMEOUT_MS
const VOICE_REWRITE_URL = process.env.VOICE_REWRITE_URL

const port = Number(PORT)
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535')
}

const recorderPort = HTTPS_PORT ? Number(HTTPS_PORT) : undefined
if (recorderPort !== undefined && (!Number.isSafeInteger(recorderPort) || recorderPort < 1 || recorderPort > 65535)) {
  throw new Error('HTTPS_PORT must be an integer between 1 and 65535')
}

const kokoroUrl = new URL((KOKORO_URL || '').trim() || 'http://localhost:6017')
if (!['http:', 'https:'].includes(kokoroUrl.protocol) || kokoroUrl.username || kokoroUrl.password || kokoroUrl.search || kokoroUrl.hash) {
  throw new Error('KOKORO_URL must be an HTTP or HTTPS base URL without credentials, query, or fragment')
}

const ttsTimeoutMs = Number(TTS_TIMEOUT_MS || 120000)
if (!Number.isSafeInteger(ttsTimeoutMs) || ttsTimeoutMs < 1000 || ttsTimeoutMs > 120000) {
  throw new Error('TTS_TIMEOUT_MS must be an integer between 1000 and 120000')
}

const wavenetUrl = new URL((WAVENET_URL || '').trim() || 'http://127.0.0.1:6019')
if (!['http:', 'https:'].includes(wavenetUrl.protocol) || wavenetUrl.username || wavenetUrl.password || wavenetUrl.search || wavenetUrl.hash) {
  throw new Error('WAVENET_URL must be an HTTP or HTTPS base URL without credentials, query, or fragment')
}

const wavenetTimeoutMs = Number(WAVENET_TIMEOUT_MS || 15000)
if (!Number.isSafeInteger(wavenetTimeoutMs) || wavenetTimeoutMs < 1000 || wavenetTimeoutMs > 60000) {
  throw new Error('WAVENET_TIMEOUT_MS must be an integer between 1000 and 60000')
}

const piperPort = Number(PIPER_PORT || 5000)
if (!Number.isSafeInteger(piperPort) || piperPort < 1 || piperPort > 65535) {
  throw new Error('PIPER_PORT must be an integer between 1 and 65535')
}

const rewriteUrl = new URL((VOICE_REWRITE_URL || '').trim() || 'http://127.0.0.1:6000/api/speech-rewrite')
if (!['http:', 'https:'].includes(rewriteUrl.protocol) || rewriteUrl.username || rewriteUrl.password || rewriteUrl.search || rewriteUrl.hash) {
  throw new Error('VOICE_REWRITE_URL must be an HTTP or HTTPS URL without credentials, query, or fragment')
}

module.exports = {
  host: HOST || 'localhost',
  port,
  recorderPort,
  speechAvailable: VOICE_ENABLED === 'true' && Boolean((OPENAI_API_KEY || '').trim()),
  openaiApiKey: (OPENAI_API_KEY || '').trim(),
  transcriptionModel: (VOICE_TRANSCRIPTION_MODEL || '').trim() || 'gpt-transcribe',
  rewriteUrl: rewriteUrl.href,
  localTtsAvailable: TTS_ENABLED === 'true',
  wavenetAvailable: TTS_ENABLED === 'true' && WAVENET_ENABLED === 'true',
  ttsProvider: (TTS_PROVIDER || '').trim() || 'kokoro',
  ttsFallbacks: (TTS_FALLBACKS ?? 'piper').split(',').map(id => id.trim()).filter(Boolean),
  // tts-1 honors the speed field; gpt-4o-mini-tts may ignore it.
  openaiTtsModel: (OPENAI_TTS_MODEL || '').trim() || 'tts-1',
  openaiTtsVoice: (OPENAI_TTS_VOICE || '').trim() || 'alloy',
  wavenetUrl: wavenetUrl.href.replace(/\/+$/, ''),
  wavenetTimeoutMs: Math.min(wavenetTimeoutMs, ttsTimeoutMs),
  kokoroUrl: kokoroUrl.href.replace(/\/$/, ''),
  kokoroVoice: (KOKORO_VOICE || '').trim() || 'af_heart',
  piperUrl: `http://127.0.0.1:${piperPort}`,
  piperVoice: (PIPER_VOICE || '').trim() || 'en_US-hifi_tts_92-medium',
  ttsTimeoutMs,
}
