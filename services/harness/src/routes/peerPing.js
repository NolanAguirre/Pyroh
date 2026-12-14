const { services } = require('../distributed/runtime')

const peerPing = (req, res) => res.json({ peerId: services().peerId, callerPeerId: req.peer.peerId })

module.exports = peerPing
