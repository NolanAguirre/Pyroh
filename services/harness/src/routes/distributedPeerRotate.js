const { rotateInboundPeerCredential } = require('../server/remotes')
const { inboundRoute } = require('../distributed/admin/request')
const { publicConfiguration } = require('../distributed/admin/configuration')

module.exports = inboundRoute(['credential'], (req, res) => {
  const peer = rotateInboundPeerCredential({ peerId: req.params.peerId, credential: req.body.credential })
  if (!peer) return res.status(503).json({ error: 'distributed_disabled' })
  return res.json(publicConfiguration())
})
