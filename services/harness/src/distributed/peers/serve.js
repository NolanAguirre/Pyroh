const { services } = require('../runtime')
const { createHello } = require('./protocol')

const serve = (req, res, operation, request) => {
  const { storage, peerId } = services()
  res.set('Cache-Control', 'no-store')
  try {
    const input = request()
    if (!input || typeof input !== 'object') return res.status(400).json({ error: 'invalid_request' })
    const result = storage[operation](req.peerAuth, input)
    return res.type('application/json').send(JSON.stringify(result))
  } catch (error) {
    if (error.code === 'replay_unavailable') {
      return res.status(410).json({ error: error.code, hello: createHello(peerId, Date.now()), recipient: req.peer.peerId })
    }
    if (['workspace_denied', 'untrusted_peer', 'wrong_owner'].includes(error.code)) {
      return res.status(403).json({ error: 'forbidden' })
    }
    if (error instanceof SyntaxError) return res.status(400).json({ error: 'invalid_request' })
    throw error
  }
}

module.exports = { serve }
