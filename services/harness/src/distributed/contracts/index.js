const constants = require('./constants')
const schemaExports = require('./schemas')
const protocol = require('./protocol')
const ownership = require('./ownership')
const { EXAMPLES } = require('./examples')

module.exports = { ...constants, ...schemaExports, ...protocol, ...ownership, EXAMPLES }
