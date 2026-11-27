const config = require('../config')
const tts = require('../providers/cloud')
const createSpeechRoute = require('../speechRoute')

module.exports = createSpeechRoute({ tts, available: config.wavenetAvailable, wavenet: true, aligned: true }).handlers
