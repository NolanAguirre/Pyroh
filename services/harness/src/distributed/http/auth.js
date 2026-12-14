const { services } = require('../runtime')

const authenticate = (req, res, next) => {
  const credential = /^Bearer ([0-9a-f]{64})$/i.exec(req.get('authorization') || '')?.[1]
  const peerId = req.get('x-harness-peer-id')
  if (!credential || !peerId) return res.status(401).json({ error: 'untrusted_peer' })
  try {
    const auth = { peerId, credential }
    req.peer = services().identities.authenticatePeer(auth)
    // Authorization APIs need the authenticated credential as well as the public peer.
    req.peerAuth = auth
  } catch {
    return res.status(401).json({ error: 'untrusted_peer' })
  }
  return next()
}

const localAdministration = (req, res, next) => {
  // Deny even revoked or malformed bearer credentials, without logging secrets.
  if (/^\s*Bearer(?:\s|$)/i.test(req.get('authorization') || '') || req.get('x-harness-peer-id')) {
    return res.status(403).json({ error: 'peer_admin_denied' })
  }
  return next()
}

module.exports = { authenticate, localAdministration }
