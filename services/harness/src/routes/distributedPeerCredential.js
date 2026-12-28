const { setPeerCredential } = require('../server/remotes')
const { adminRoute } = require('../distributed/admin/request')
const { publicConfiguration } = require('../distributed/admin/configuration')

module.exports = adminRoute(['credential'], (req, res) => {
  setPeerCredential({ peerId: req.params.peerId, credential: req.body.credential })
  return res.json(publicConfiguration())
})
