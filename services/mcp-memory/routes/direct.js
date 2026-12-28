const { registerMcpRoute } = require('../lib/mcp-route')
const { isDirectScope } = require('../lib/direct-grants')

const registerDirect = (app) => {
  registerMcpRoute(app, '/mcp/direct/:workspaceId/:sessionId', (scope) => {
    if (!isDirectScope(scope)) return null
    return { direct: scope, sourceSessionId: scope.sessionId, memorySessionId: scope.sessionId }
  })
}

module.exports = registerDirect
