const peerContentFinalize = async (req, res) => {
  const content = require('../distributed/flag').load('content')
  if (!content) return res.status(503).json({ error: 'distributed_disabled' })
  return res.json(await content.finalize(req.peerAuth, req.params.id))
}

module.exports = peerContentFinalize
