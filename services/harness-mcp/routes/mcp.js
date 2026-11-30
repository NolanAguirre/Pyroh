const { createBackend } = require('../lib/backend')
const { createMcp } = require('../lib/mcp')

const createMcpRoute = () => {
  const backend = createBackend()
  const mcp = createMcp(backend)
  return async (req, res) => {
    const { token } = req.params
    if (!/^[a-f0-9]{64}$/.test(token)) return res.status(403).json({ error: 'Invalid workspace credential' })
    try { await backend.request(token, 'authenticate') }
    catch (err) { return res.status(err.status === 403 ? 403 : 503).json({ error: err.message }) }
    if (req.method !== 'POST') return res.set('Allow', 'POST').status(405).end()
    const response = await mcp.handleMessage(req.body, token)
    if (!response) return res.status(202).end()
    return res.json(response)
  }
}

module.exports = { createMcpRoute }
