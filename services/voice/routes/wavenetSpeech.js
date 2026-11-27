// WAVs are cached by pronunciation-adjusted text and effective WaveNet voice, speed, pitch, language and format.
// Aligned speech also caches sentence WAVs, rebuilding timing and source offsets for each request.
const config = require('../config')
const tts = require('../providers/cloud')
const createSpeechRoute = require('../speechRoute')

module.exports = createSpeechRoute({ tts, available: config.wavenetAvailable, wavenet: true }).handlers
