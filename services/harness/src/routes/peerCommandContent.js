const { load } = require('../distributed/flag')

module.exports = async (req, res) => {
  const content = load('content')
  if (!content) return res.status(503).json({ error: 'distributed_disabled' })
  res.set('Cache-Control', 'no-store')
  try {
    const result = await content.exportCommandContent(req.peerAuth, req.body)
    return res.type('application/json').send(JSON.stringify(result))
  } catch (error) {
    if (['workspace_denied', 'untrusted_peer', 'wrong_owner', 'replay_unavailable'].includes(error.code)) {
      return res.status(403).json({ error: 'forbidden' })
    }
    throw error
  }
}
