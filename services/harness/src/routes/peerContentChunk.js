const peerContentChunk = async (req, res) => {
  const content = require('../distributed/flag').load('content')
  if (!content) return res.status(503).json({ error: 'distributed_disabled' })
  const { id, fileId, index } = req.params
  if (!/^(0|[1-9][0-9]*)$/.test(index)) return res.status(400).json({ error: 'content_invalid' })
  if (req.method === 'GET') {
    const bytes = await content.getChunk(req.peerAuth, id, fileId, Number(index))
    return res.type('application/octet-stream').send(bytes)
  }
  return res.json(await content.putChunk(req.peerAuth, id, fileId, Number(index), req.rawBody))
}

module.exports = peerContentChunk
