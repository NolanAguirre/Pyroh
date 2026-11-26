const { respond } = require('../registry/mcpHttp')
const { describe } = require('../registry/mcp')

module.exports = respond(workspace => describe(workspace))
