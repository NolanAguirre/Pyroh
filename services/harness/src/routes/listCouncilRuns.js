const council = require('../council')

const listCouncilRuns = (req, res) => {
  const { workspaceId } = req.query
  if (workspaceId !== undefined && (typeof workspaceId !== 'string' || !/^w_[a-zA-Z0-9]+$/.test(workspaceId))) {
    return res.status(400).json({ error: 'Invalid workspaceId' })
  }
  res.set('Cache-Control', 'no-store').json({ runs: council.list(workspaceId) })
}

module.exports = listCouncilRuns
