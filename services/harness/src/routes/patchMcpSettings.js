const { respond } = require('../registry/mcpHttp')
const { patchSettings } = require('../store/mcpRegistry')

module.exports = respond((workspace, req) => patchSettings(workspace, req.body))
