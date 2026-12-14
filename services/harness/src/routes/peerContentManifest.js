const peerContentManifest = async (req, res) => {
  const content = require('../distributed/flag').load('content')
  if (!content) return res.status(503).json({ error: 'distributed_disabled' })
  if (req.body?.operation === 'create') return res.json(await content.create(req.peerAuth, req.body))
  if (req.body?.operation === 'read') return res.json(await content.readManifest(req.peerAuth, req.body.id))
  return res.status(400).json({ error: 'invalid_request' })
}

module.exports = peerContentManifest
