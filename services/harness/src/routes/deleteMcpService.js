const { respond } = require('../registry/mcpHttp')
const { deleteService } = require('../store/mcpRegistry')

module.exports = respond((workspace, req) => deleteService(workspace, req.params.serviceId, req.body))
