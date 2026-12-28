const { revokePeer } = require('../server/remotes')
const { services } = require('../distributed/runtime')
const { adminRoute } = require('../distributed/admin/request')
const { publicConfiguration } = require('../distributed/admin/configuration')

// Revocation also requests stops and aborts for running work. Only count
// queued tickets that became invalidated during this revoke.
const invalidatedQueue = peerId => {
  const { identities } = services()
  const ids = new Set()
  let after = 0
  while (after !== null) {
    const { items, next } = identities.listInvalidatedWork({ after, limit: 1000 })
    for (const item of items) {
      if (item.peerId === peerId && item.state === 'invalidated' && item.reason === 'peer_revoked') ids.add(item.id)
    }
    after = next
  }
  return ids
}

module.exports = adminRoute([], (req, res) => {
  const { peerId } = req.params
  const previous = invalidatedQueue(peerId)
  revokePeer(peerId)
  const invalidated = invalidatedQueue(peerId)
  for (const id of previous) invalidated.delete(id)
  return res.json({ ...publicConfiguration(), invalidatedCount: invalidated.size })
})
