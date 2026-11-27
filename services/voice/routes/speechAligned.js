const tts = require('../providers')
const createSpeechRoute = require('../speechRoute')

module.exports = createSpeechRoute({ tts, aligned: true }).handlers
