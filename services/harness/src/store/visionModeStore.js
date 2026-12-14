const config = require('../config')

module.exports = require('../plugins/vision/store')(config.writeDir)
