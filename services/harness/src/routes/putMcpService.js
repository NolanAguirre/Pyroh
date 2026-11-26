const { respond } = require('../registry/mcpHttp')
const { putService } = require('../store/mcpRegistry')

module.exports = respond((workspace, req) => putService(workspace, req.params.serviceId, req.body))
