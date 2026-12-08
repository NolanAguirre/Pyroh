const crypto = require('node:crypto')
const { validateContract } = require('../contracts/protocol')
const { demand, uuid } = require('./state')
const { activePeer, audit, invalidate } = require('./access')

const publicSigningKey = key => ({ peerId: key.peerId, keyId: key.keyId, publicKey: key.publicKey,
  enabled: key.enabled, revision: key.revision, enrolledAt: key.enrolledAt, revokedAt: key.revokedAt })
const pinnedKey = publicKey => {
  demand(typeof publicKey === 'string' && publicKey.startsWith('-----BEGIN PUBLIC KEY-----'),
    'invalid_contract', 'An Ed25519 public SPKI PEM key is required')
  let key
  try { key = crypto.createPublicKey(publicKey) } catch { demand(false, 'invalid_contract', 'Invalid signing public key') }
  demand(key.asymmetricKeyType === 'ed25519', 'invalid_contract', 'Ownership requires an Ed25519 public key')
  return { keyId: crypto.createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex'),
    publicKey: key.export({ type: 'spki', format: 'pem' }) }
}
const signingPeer = (state, peerId) => {
  uuid(peerId)
  if (peerId !== state.peerId) activePeer(state, peerId)
}
const resolveSigningKey = (state, { peerId, keyId }) => {
  signingPeer(state, peerId)
  if (keyId !== undefined) validateContract('digest', keyId)
  const key = (state.signingKeys || []).find(item => item.peerId === peerId && item.enabled &&
    (keyId === undefined || item.keyId === keyId))
  demand(key, 'untrusted_peer', 'No current explicitly enrolled signing key')
  return publicSigningKey(key)
}
const invalidateSigningPeer = (state, peerId, reason) => invalidate(state,
  ticket => ticket.ownershipPeers?.includes(peerId), reason)

// Administrative enrollment only: no trust-on-first-use, key generation or
// private key storage. Retired public keys remain for audit, never authority.
const createSigningKeys = ({ transaction }) => {
  const enrollOwnershipSigningKey = ({ peerId, publicKey }) => transaction(state => {
    signingPeer(state, peerId)
    const key = pinnedKey(publicKey)
    state.signingKeys ||= []
    demand(!state.signingKeys.some(item => item.peerId === peerId && (item.enabled || item.keyId === key.keyId)),
      'id_conflict', 'Use explicit rotation and a fresh signing key')
    const record = { peerId, ...key, enabled: true, revision: 1, enrolledAt: Date.now(), revokedAt: null }
    state.signingKeys.push(record)
    audit(state, 'ownership_signing_key_enrolled', { peerId })
    return publicSigningKey(record)
  })
  const rotateOwnershipSigningKey = ({ peerId, previousKeyId, publicKey }) => transaction(state => {
    signingPeer(state, peerId)
    validateContract('digest', previousKeyId)
    const previous = (state.signingKeys || []).find(item => item.peerId === peerId && item.keyId === previousKeyId)
    demand(previous && !state.signingKeys.some(item => item.peerId === peerId && item.enabled && item !== previous),
      'id_conflict', 'Signing key rotation predecessor does not match')
    const key = pinnedKey(publicKey)
    demand(!state.signingKeys.some(item => item.peerId === peerId && item.keyId === key.keyId),
      'id_conflict', 'Signing keys cannot be reused')
    previous.enabled = false
    previous.revision += 1
    previous.revokedAt ||= Date.now()
    const record = { peerId, ...key, enabled: true, revision: 1, enrolledAt: Date.now(), revokedAt: null }
    state.signingKeys.push(record)
    invalidateSigningPeer(state, peerId, 'ownership_signing_key_rotated')
    audit(state, 'ownership_signing_key_rotated', { peerId })
    return publicSigningKey(record)
  })
  const revokeOwnershipSigningKey = ({ peerId, keyId }) => transaction(state => {
    uuid(peerId)
    validateContract('digest', keyId)
    const key = (state.signingKeys || []).find(item => item.peerId === peerId && item.keyId === keyId)
    demand(key, 'untrusted_peer', 'Unknown signing key')
    key.enabled = false
    key.revision += 1
    key.revokedAt ||= Date.now()
    invalidateSigningPeer(state, peerId, 'ownership_signing_key_revoked')
    audit(state, 'ownership_signing_key_revoked', { peerId })
    return publicSigningKey(key)
  })
  const getOwnershipSigningKey = request => transaction(state => resolveSigningKey(state, request))
  return { enrollOwnershipSigningKey, rotateOwnershipSigningKey, revokeOwnershipSigningKey, getOwnershipSigningKey }
}

module.exports = { createSigningKeys, resolveSigningKey, publicSigningKey }
