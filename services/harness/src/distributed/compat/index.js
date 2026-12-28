const { load } = require('../flag')
const { contentDigest, validateContract, requireNegotiatedProtocol } = require('../contracts')
const { createHello, checkHello } = require('../peers/protocol')
const { start, instance, current, checkInbound, save, invalidate, failure } = require('./cache')

const inbound = new Map()
const pending = new Map()
const reasons = new Set(['incompatible_version', 'missing_capability', 'clock_skew', 'untrusted_peer'])
const connection = peerId => load('runtime').services().identities.getPullConnection(peerId)
const agreement = ({ protocol, capabilities }) => ({ protocol, capabilities })

const requireAgreement = (peerId, protocol) => {
  const result = agreement(current(connection(peerId).trust))
  if (protocol !== undefined) requireNegotiatedProtocol(protocol, result)
  return result
}
const negotiated = peerId => {
  try { return requireAgreement(peerId) } catch { return null }
}

const negotiatePeer = (remote, local, trust) => {
  try {
    return checkHello(remote, local, trust.peerId)
  } catch (error) {
    const reason = reasons.has(error.code) ? error.code : 'incompatible_version'
    throw failure(reason, 'Peer hello rejected')
  }
}

const refresh = async trust => {
  const localInstance = instance()
  const local = createHello(trust.local, Date.now())
  const response = await require('../http/client').request(trust.peerId, { path: '/api/peer/hello' })
  if (localInstance !== instance() || contentDigest(connection(trust.peerId).trust) !== contentDigest(trust)) {
    throw failure('untrusted_peer', 'Peer connection changed')
  }
  try {
    if (!response.ok) {
      const code = response.json?.error
      if (reasons.has(code)) throw failure(code, 'Peer refused negotiation')
      if (response.status === 401 || response.status === 403) throw failure('untrusted_peer', 'Peer authentication failed')
      if ([400, 404, 405, 426].includes(response.status) || response.reason === 'invalid_response') {
        throw failure('incompatible_version', 'Peer hello is unavailable')
      }
      throw failure(response.reason || 'peer_http_error', 'Peer hello failed')
    }
    const result = negotiatePeer(response.json, local, trust)
    const remoteInstance = response.headers['x-harness-peer-instance']
    try { validateContract('uuid', remoteInstance) } catch {
      throw failure('incompatible_version', 'Missing or invalid peer instance')
    }
    save(trust, { ...result, localInstance, remoteInstance, agreedAt: Date.now() })
    return result
  } catch (error) {
    if (reasons.has(error.code)) invalidate(trust, error.code)
    throw error
  }
}

const hello = async peerId => {
  const { trust } = connection(peerId)
  try { return agreement(current(trust)) } catch (error) {
    if (!reasons.has(error.code) && error.code !== 'invalid_contract') throw error
  }
  const key = contentDigest(trust)
  if (!pending.has(key)) pending.set(key, refresh(trust).finally(() => pending.delete(key)))
  return pending.get(key)
}

// A caller may read the public hello alone. Only a matching authenticated
// counter-offer opens the data routes, and only for these two incarnations.
const authenticatedTrust = req => {
  const { trust } = connection(req.peer.peerId)
  if (trust.revision !== req.peer.revision || trust.credentialVersion !== req.peer.credentialVersion) {
    throw failure('untrusted_peer', 'Peer credentials changed')
  }
  return trust
}

const acceptHello = req => {
  const { peerId } = req.peer
  const local = createHello(load('runtime').services().peerId, Date.now())
  const offer = req.get('x-harness-peer-hello')
  if (offer === undefined) return local
  const trust = authenticatedTrust(req)
  const remoteInstance = req.get('x-harness-peer-instance')
  let result
  try {
    result = negotiatePeer(JSON.parse(offer), local, trust)
    validateContract('uuid', remoteInstance)
  } catch (error) {
    inbound.delete(peerId)
    const reason = reasons.has(error.code) ? error.code : 'incompatible_version'
    invalidate(trust, reason)
    throw failure(reason, 'Invalid peer hello')
  }
  // A restarted peer may initiate contact before our next maintenance tick.
  let previous
  try { previous = current(trust) } catch (error) {
    if (!reasons.has(error.code) && error.code !== 'invalid_contract') throw error
  }
  if (previous && previous.remoteInstance !== remoteInstance) invalidate(trust, 'incompatible_version', previous)
  inbound.set(peerId, { ...result, remoteInstance, localInstance: instance(),
    binding: contentDigest(trust), agreedAt: Date.now() })
  return local
}

const authorize = req => {
  const entry = inbound.get(req.peer.peerId)
  const trust = authenticatedTrust(req)
  if (!entry || req.get('x-harness-peer-instance') !== entry.remoteInstance ||
      req.get('x-harness-peer-agreement') !== entry.localInstance) {
    throw failure('incompatible_version', 'Peer hello required')
  }
  checkInbound(entry, trust)
  return entry
}

// A conflicting embedded hello must also fence later content requests
// which do not carry an embedded hello of their own.
const reject = (req, reason) => {
  const { peerId } = req.peer
  if (!req.peerAgreement || req.peerAgreement !== inbound.get(peerId)) return
  inbound.delete(peerId)
  const { trust } = connection(peerId)
  if (req.peerAgreement.binding === contentDigest(trust)) invalidate(trust, reason)
}

module.exports = { hello, negotiated, requireAgreement, start, instance, acceptHello, authorize, reject, current, invalidate }
