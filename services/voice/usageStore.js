const fs = require('fs')
const path = require('path')
const os = require('os')
const crypto = require('crypto')

const VOICE_USAGE_DIR = process.env.VOICE_USAGE_DIR
const configuredDir = (VOICE_USAGE_DIR || '').trim()
const directory = configuredDir
  ? path.resolve(configuredDir.startsWith('~/') ? path.join(os.homedir(), configuredDir.slice(2)) : configuredDir)
  : path.join(os.homedir(), '.harness', 'voice-usage')
const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null

const recordTranscription = async (model, payload) => {
  const recordedAt = new Date().toISOString()
  const usage = payload?.usage
  const event = {
    id: crypto.randomUUID(), recordedAt, model,
    seconds: nonnegative(usage?.seconds) ?? nonnegative(payload?.duration),
    inputTokens: nonnegative(usage?.input_tokens),
    outputTokens: nonnegative(usage?.output_tokens),
    totalTokens: nonnegative(usage?.total_tokens),
    inputAudioTokens: nonnegative(usage?.input_token_details?.audio_tokens),
    inputTextTokens: nonnegative(usage?.input_token_details?.text_tokens),
  }
  await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 })
  // One append per completed provider response, with no audio, transcript, or credentials.
  await fs.promises.appendFile(path.join(directory, `${recordedAt.slice(0, 10)}.jsonl`), `${JSON.stringify(event)}\n`, { mode: 0o600 })
}

module.exports = { recordTranscription }
