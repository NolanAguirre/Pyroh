const { createBackend } = require('../lib/backend')
const { createMcp, invalidMessage } = require('../lib/mcp')

const createMcpRoute = (scope = 'workspace') => {
  return async (req, res) => {
    const { token } = req.params
    if (!/^[a-f0-9]{64}$/.test(token)) return res.status(403).json({ error: `Invalid ${scope === 'agent' ? 'delegation' : scope} credential` })
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    const backend = createBackend(controller.signal)
    const mcp = createMcp(backend)
    let context
    try { context = await backend.request(token, scope, 'authenticate') }
    catch (err) { return res.status(err.status === 403 ? 403 : 503).json({ error: err.message }) }
    if (req.method !== 'POST') return res.set('Allow', 'POST').status(405).end()
    const response = await mcp.handleMessage(req.body, token, scope, context)
    if (!response) return res.status(202).end()
    return res.status(scope === 'agent' && invalidMessage(req.body, scope) ? 400 : 200).json(response)
  }
}

module.exports = { createMcpRoute }
