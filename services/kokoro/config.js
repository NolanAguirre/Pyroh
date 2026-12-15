const path = require('node:path')

const HOST = process.env.HOST
const PORT = process.env.PORT
const KOKORO_TIMEOUT_MS = process.env.KOKORO_TIMEOUT_MS
const QUEUE_DIR = process.env.QUEUE_DIR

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
  maxJsonBytes: 32 * 1024,
  maxTextUtf16Units: 4000,
  maxTextUtf8Bytes: 16000,
  minSpeed: 0.5,
  maxSpeed: 2,
  timeoutMs: integer(KOKORO_TIMEOUT_MS, 110000, 1000, 300000, 'KOKORO_TIMEOUT_MS'),
  queueDir: path.resolve(QUEUE_DIR || '/tmp/harness/queues/kokoro'),
  maxAudioBytes: 32 * 1024 * 1024,
}
