const tts = require('../providers')
const createSpeechRoute = require('../speechRoute')

module.exports = createSpeechRoute({ tts, provider: 'wavenet', aligned: true }).handlers
