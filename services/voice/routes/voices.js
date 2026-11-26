const tts = require('../providers')
const createVoicesRoute = require('../voicesRoute')

module.exports = createVoicesRoute({ tts }).handler
