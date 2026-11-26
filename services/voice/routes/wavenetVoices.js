const config = require('../config')
const tts = require('../providers/cloud')
const createVoicesRoute = require('../voicesRoute')

module.exports = createVoicesRoute({ tts, available: config.wavenetAvailable }).handler
