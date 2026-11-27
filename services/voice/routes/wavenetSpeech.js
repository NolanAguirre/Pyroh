// WAVs are cached by pronunciation-adjusted text and effective WaveNet voice, speed, pitch, language and format.
// These settings change the recording, while aligned speech bypasses the WAV cache to retain timing and source offsets.
const config = require('../config')
const tts = require('../providers/cloud')
const createSpeechRoute = require('../speechRoute')

module.exports = createSpeechRoute({ tts, available: config.wavenetAvailable, wavenet: true }).handlers
