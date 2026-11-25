const HOST = process.env.HOST
const PORT = process.env.PORT
const VOICE_ENABLED = process.env.VOICE_ENABLED
const OPENAI_API_KEY = process.env.OPENAI_API_KEY
const VOICE_TRANSCRIPTION_MODEL = process.env.VOICE_TRANSCRIPTION_MODEL

const port = Number(PORT)
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535')
}

module.exports = {
  host: HOST || 'localhost',
  port,
  speechAvailable: VOICE_ENABLED === 'true' && Boolean((OPENAI_API_KEY || '').trim()),
  openaiApiKey: (OPENAI_API_KEY || '').trim(),
  transcriptionModel: (VOICE_TRANSCRIPTION_MODEL || '').trim() || 'gpt-transcribe',
}
