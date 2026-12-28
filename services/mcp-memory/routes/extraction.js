const { registerMcpRoute } = require('../lib/mcp-route')
const { isSessionId } = require('../lib/store')

const registerExtraction = (app) => {
  registerMcpRoute(app, '/mcp/:sourceSessionId/:memorySessionId', ({ sourceSessionId, memorySessionId }) => {
    if (!isSessionId(sourceSessionId) || !isSessionId(memorySessionId)) return null
    // A direct URL missing its final session id must never become an extraction.
    if (sourceSessionId.toLowerCase() === 'direct') return null
    return { sourceSessionId, memorySessionId }
  })
}

module.exports = registerExtraction
