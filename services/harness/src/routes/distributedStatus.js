const { readPeers } = require('../server/remotes')
const { services } = require('../distributed/runtime')
const { adminRoute } = require('../distributed/admin/request')

const nonnegative = value => Number.isSafeInteger(value) && value >= 0 ? value : null

module.exports = adminRoute([], (_req, res) => {
  // Card 08 can supply a synchronous reader of durable local progress.
  const { peerStatus } = services()
  const peers = readPeers().peers.map(({ peerId }) => {
    const status = peerStatus?.(peerId)
    const cursor = status?.cursor
    return {
      peerId,
      lastContactAt: nonnegative(status?.lastContactAt),
      ...(status?.reason === 'peer_offline' && { reason: 'peer_offline' }),
      cursor: typeof cursor === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(cursor) ? cursor : null,
      pendingOutboxCount: nonnegative(status?.pendingOutboxCount),
    }
  })
  return res.json({ peers })
})
