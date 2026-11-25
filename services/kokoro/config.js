const path = require('node:path')

const HOST = process.env.HOST
const PORT = process.env.PORT
const KOKORO_VOICE = process.env.KOKORO_VOICE
const KOKORO_TIMEOUT_MS = process.env.KOKORO_TIMEOUT_MS
const KOKORO_STARTUP_TIMEOUT_MS = process.env.KOKORO_STARTUP_TIMEOUT_MS

const integer = (value, fallback, min, max, name) => {
  const number = Number(value || fallback)
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`)
  }
  return number
}

module.exports = {
  host: HOST || 'localhost',
  port: integer(PORT, 0, 1, 65535, 'PORT'),
  defaultVoice: KOKORO_VOICE || 'af_heart',
  timeoutMs: integer(KOKORO_TIMEOUT_MS, 110000, 1000, 300000, 'KOKORO_TIMEOUT_MS'),
  startupTimeoutMs: integer(KOKORO_STARTUP_TIMEOUT_MS, 300000, 1000, 900000, 'KOKORO_STARTUP_TIMEOUT_MS'),
  python: path.join(__dirname, 'cli/.venv/bin/python3'),
  consumer: path.join(__dirname, 'cli/consumer.py'),
  maxAudioBytes: 32 * 1024 * 1024,
}
