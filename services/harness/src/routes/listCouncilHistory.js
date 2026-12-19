const council = require('../council')

const listCouncilHistory = (req, res) => {
  const { workspaceId, offset = '0' } = req.query
  if (typeof workspaceId !== 'string' || !/^w_[a-zA-Z0-9]{1,126}$/.test(workspaceId)) {
    return res.status(400).json({ error: 'Invalid workspaceId' })
  }
  if (typeof offset !== 'string' || !/^\d+$/.test(offset) || !Number.isSafeInteger(Number(offset))) {
    return res.status(400).json({ error: 'Invalid offset' })
  }
  res.set('Cache-Control', 'no-store').json(council.history(workspaceId, Number(offset)))
}

module.exports = listCouncilHistory
