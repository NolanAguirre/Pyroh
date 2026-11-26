const HOST = process.env.HOST
const PORT = process.env.PORT
const WAVENET_VOICE = process.env.WAVENET_VOICE
const WAVENET_LANGUAGE_CODE = process.env.WAVENET_LANGUAGE_CODE
const WAVENET_TIMEOUT_MS = process.env.WAVENET_TIMEOUT_MS
const WAVENET_MAX_CONCURRENCY = process.env.WAVENET_MAX_CONCURRENCY

const integer = (value, fallback, minimum, maximum, name) => {
  const number = Number(value || fallback)
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`)
  }
  return number
}

const defaultVoice = (WAVENET_VOICE || '').trim() || 'en-US-Wavenet-F'
if (!/^[a-z]{2,3}-[A-Za-z0-9-]+-Wavenet-[A-Z]$/.test(defaultVoice)) {
  throw new Error('WAVENET_VOICE must be a Google WaveNet voice name')
}

module.exports = {
  host: (HOST || '').trim() || '127.0.0.1',
  port: integer(PORT, 6019, 1, 65535, 'PORT'),
  defaultVoice,
  languageCode: (WAVENET_LANGUAGE_CODE || '').trim(),
  timeoutMs: integer(WAVENET_TIMEOUT_MS, 15000, 1000, 30000, 'WAVENET_TIMEOUT_MS'),
  maxConcurrency: integer(WAVENET_MAX_CONCURRENCY, 4, 1, 16, 'WAVENET_MAX_CONCURRENCY'),
  maxAudioBytes: 32 * 1024 * 1024,
  sampleRate: 24000,
  catalogTtlMs: 300000
}
