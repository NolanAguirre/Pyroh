const path = require('node:path')

const PORT = process.env.PORT || '6021'
const HOST = process.env.HOST || '127.0.0.1'
const QUEUE_DIR = process.env.QUEUE_DIR || '/var/lib/harness/queues/qwen4'
const API_KEY = process.env.API_KEY || ''
const MAX_REQUEST_BYTES = process.env.MAX_REQUEST_BYTES || '1048576'
const MAX_INPUT_CHARACTERS = process.env.MAX_INPUT_CHARACTERS || '262144'
const MAX_OUTPUT_TOKENS = process.env.MAX_OUTPUT_TOKENS || '16384'
const DEFAULT_OUTPUT_TOKENS = process.env.DEFAULT_OUTPUT_TOKENS || '2048'
const JOB_TIMEOUT_SECONDS = process.env.JOB_TIMEOUT_SECONDS || '900'
const RETENTION_SECONDS = process.env.RETENTION_SECONDS || '86400'

const positiveInteger = (name, value, maximum = Number.MAX_SAFE_INTEGER) => {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 1 || number > maximum) {
    throw new Error(`${name} must be an integer from 1 to ${maximum}`)
  }
  return number
}

const maxOutputTokens = positiveInteger('MAX_OUTPUT_TOKENS', MAX_OUTPUT_TOKENS)
if (!path.isAbsolute(QUEUE_DIR)) throw new Error('QUEUE_DIR must be absolute')

module.exports = {
  model: 'Qwen/Qwen4-35B-A3B',
  port: positiveInteger('PORT', PORT, 65535),
  host: HOST,
  queueDir: QUEUE_DIR,
  apiKey: API_KEY,
  maxRequestBytes: positiveInteger('MAX_REQUEST_BYTES', MAX_REQUEST_BYTES),
  maxInputCharacters: positiveInteger('MAX_INPUT_CHARACTERS', MAX_INPUT_CHARACTERS),
  maxOutputTokens,
  defaultOutputTokens: positiveInteger('DEFAULT_OUTPUT_TOKENS', DEFAULT_OUTPUT_TOKENS, maxOutputTokens),
  timeoutSeconds: positiveInteger('JOB_TIMEOUT_SECONDS', JOB_TIMEOUT_SECONDS, 86400),
  retentionSeconds: positiveInteger('RETENTION_SECONDS', RETENTION_SECONDS, 31536000),
}
