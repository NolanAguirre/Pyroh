const path = require('path')
const { isRouteId, issueIds, importIds } = require('./store')
const { findIds } = require('./scan')

const MAX_COUNT = 100

// Reserves ids already written in the workspace source before issuing, so a
// database that has not seen this repo (a new machine, a fresh pull) does not
// reissue them. A failed scan never blocks issuing.
const importWorkspace = (dir) => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return
  const repoDir = path.resolve(dir)
  try {
    importIds(findIds(repoDir), repoDir)
  } catch (err) {
    console.error(`dev id import failed for ${repoDir}: ${err.message}`)
  }
}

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
  if (source === 'prefetch') importWorkspace(req.query.dir)
  return res.json(issueIds(Math.min(count, MAX_COUNT), { workspaceId, sessionId: sessionId || null, source }))
}

module.exports = { createIssueRoute }
