const { enrollPeerWithCredential } = require('../server/remotes')
const { inboundRoute } = require('../distributed/admin/request')
const { publicConfiguration } = require('../distributed/admin/configuration')

module.exports = inboundRoute(['peerId', 'endpoint', 'credential'], (req, res) => {
  const { peerId, endpoint, credential } = req.body
  const peer = enrollPeerWithCredential({ peerId, endpoint, credential })
  if (!peer) return res.status(503).json({ error: 'distributed_disabled' })
  return res.json(publicConfiguration())
})
