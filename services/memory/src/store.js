const config = require('./config')
const { createStore } = require('./shared/store')

module.exports = createStore(config)
