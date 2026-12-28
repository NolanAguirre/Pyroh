const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const config = require('../../config')
const { readJson, writeJson } = require('../../store/jsonFile')
const { PROTOCOL, CAPABILITIES, contentDigest, contractError, requireNegotiatedProtocol,
  validateContract } = require('../contracts')
const { enabled } = require('../flag')

const directory = path.join(config.writeDir, 'distributed', 'compat')
const instanceFile = path.join(directory, 'instance.json')
const lifetime = 60 * 60 * 1000

// The API and maintenance worker have different process lifetimes. Publish
// the API incarnation once at mount so both see the same restart boundary.
const start = () => {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  return writeJson(instanceFile, randomUUID())
}

const instance = () => validateContract('uuid', readJson(instanceFile))
const fileFor = ({ local, peerId }) => path.join(directory,
  validateContract('uuid', local) + '.' + validateContract('uuid', peerId) + '.json')

const failure = (code, detail) => contractError(code + ': ' + detail, code)
const fresh = (entry, trust) => {
  const age = Date.now() - entry.agreedAt
  return Number.isSafeInteger(entry.agreedAt) && age >= 0 && age < lifetime &&
    entry.localInstance === instance() && entry.binding === contentDigest(trust)
}

const read = trust => {
  try { return readJson(fileFor(trust)) } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

const checkInbound = (entry, trust) => {
  if (!fresh(entry, trust)) throw failure('incompatible_version', 'Peer hello expired')
  // The maintenance worker may have learned of a restart or a conflicting
  // hello since the API accepted this inbound offer.
  const outbound = read(trust)
  if (outbound?.binding !== entry.binding || outbound.localInstance !== entry.localInstance) return
  if (outbound.reason && outbound.failedAt > entry.agreedAt) {
    throw failure(outbound.reason, 'Peer negotiation failed')
  }
  if (outbound.agreedAt > entry.agreedAt && outbound.remoteInstance !== entry.remoteInstance) {
    throw failure('incompatible_version', 'Peer instance changed')
  }
}

// This reader is also used under the identity lock with a pinned trust
// stamp. It must never call back into identity or lifecycle storage.
const current = (trust, expected) => {
  if (!enabled()) throw failure('distributed_disabled', 'Distributed work is disabled')
  const entry = read(trust)
  if (entry?.reason && entry.binding === contentDigest(trust) && entry.localInstance === instance()) {
    throw failure(entry.reason, 'Peer negotiation failed')
  }
  if (!entry || !fresh(entry, trust) || expected && entry.remoteInstance !== expected) {
    throw failure('incompatible_version', 'A fresh peer agreement is required')
  }
  validateContract('uuid', entry.remoteInstance)
  requireNegotiatedProtocol(PROTOCOL, entry)
  if (entry.capabilities.some(name => !CAPABILITIES.includes(name))) {
    throw failure('missing_capability', 'Unexpected peer capability')
  }
  return entry
}

const save = (trust, entry) => writeJson(fileFor(trust), { ...entry, binding: contentDigest(trust) })

const invalidate = (trust, reason, previous) => {
  const saved = read(trust)
  // An old in-flight response cannot cancel a newer agreement.
  if (previous && (saved?.agreedAt !== previous.agreedAt || saved?.remoteInstance !== previous.remoteInstance ||
      saved?.binding !== previous.binding || saved?.localInstance !== previous.localInstance)) return
  save(trust, { localInstance: instance(), failedAt: Date.now(), reason })
}

module.exports = { start, instance, checkInbound, current, save, invalidate, failure }
