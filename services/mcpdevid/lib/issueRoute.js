const { isRouteId, issueIds } = require('./store')

const MAX_COUNT = 100

const createIssueRoute = source => (req, res) => {
  const { workspaceId, sessionId } = req.params
  if (!isRouteId(workspaceId) || (sessionId !== undefined && !isRouteId(sessionId))) {
    return res.status(400).json({ error: 'invalid workspace or session id' })
  }
  if (req.method !== 'POST') return res.set('Allow', 'POST').status(405).json({ error: 'only POST is supported' })
  const count = Number(req.query.count)
  if (!Number.isInteger(count) || count < 1 || (source === 'mcp' && count > MAX_COUNT)) {
    return res.status(400).json({ error: source === 'mcp'
      ? `count must be an integer from 1 to ${MAX_COUNT}` : 'count must be a positive integer' })
  }
  return res.json(issueIds(Math.min(count, MAX_COUNT), { workspaceId, sessionId: sessionId || null, source }))
}

module.exports = { createIssueRoute }
