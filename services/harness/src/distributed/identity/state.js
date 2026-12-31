const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const fileLock = require('../../store/fileLock')
const { readJson, writeJson } = require('../../store/jsonFile')
const { isWindows } = require('../../store/storageFs')
const { validateContract, canonicalJson } = require('../contracts/protocol')

const fail = (code, message) => {
  throw Object.assign(new Error(message), { code, status: code === 'id_conflict' ? 409 : 403 })
}
const demand = (condition, code, message) => {
  if (!condition) fail(code, message)
}
const copy = value => JSON.parse(JSON.stringify(value))
const hash = value => crypto.createHash('sha256').update(value).digest('hex')
const same = (left, right) => canonicalJson(left) === canonicalJson(right)
const uuid = value => validateContract('uuid', value)
const hostBinding = () => {
  try { return hash(fs.readFileSync('/etc/machine-id', 'utf8').trim()) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    return hash(`${os.platform()}:${os.hostname()}:${os.homedir()}`)
  }
}
const privateDirectory = dir => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!isWindows) fs.chmodSync(dir, 0o700)
}

// Anchors live outside the copied application data. A move is recognized only
// when its former location is gone. Copying both data and anchor on the same
// host after removing the original is indistinguishable from a move: operators
// must call reenrollClone for such copies before enabling remote work.
const createIdentityState = ({ writeDir, anchorDir }) => {
  const directory = path.join(writeDir, 'distributed', 'identity')
  const relativeAnchor = path.relative(path.resolve(writeDir), path.resolve(anchorDir))
  demand(relativeAnchor === '..' || relativeAnchor.startsWith(`..${path.sep}`) || path.isAbsolute(relativeAnchor),
    'invalid_contract', 'Identity anchors must live outside the application data directory')
  const file = path.join(directory, 'state.json')
  const anchorFile = id => path.join(anchorDir, `${uuid(id)}.json`)
  const publicInstallation = state => ({ peerId: state.peerId, enrolledAt: state.enrolledAt })
  const fresh = previous => {
    const peerId = crypto.randomUUID()
    const anchorId = crypto.randomUUID()
    const secret = crypto.randomBytes(32).toString('hex')
    const state = {
      version: 1, peerId, anchorId, anchorHash: hash(secret), enrolledAt: Date.now(),
      retiredPeerIds: previous ? [...previous.retiredPeerIds, previous.peerId] : [],
      entities: [], sessions: [], runs: [], peers: [], mappings: [], targets: [], content: [], tickets: [], audit: [],
      signingKeys: [], handoffGrants: [],
    }
    writeJson(anchorFile(anchorId), { peerId, secret, host: hostBinding(), storagePath: fs.realpathSync(directory) })
    return state
  }
  const readState = () => {
    const state = readJson(file)
    if (state) demand(state.version === 1, 'invalid_contract', 'Unsupported identity store version')
    return state
  }
  const readAnchor = (state, location) => {
    const anchor = readJson(location)
    demand(anchor && anchor.peerId === state.peerId && hash(anchor.secret) === state.anchorHash &&
      anchor.host === hostBinding(), 'reenrollment_required', 'Installation anchor is missing or belongs to another host')
    return anchor
  }
  const assertAnchor = state => {
    const location = anchorFile(state.anchorId)
    const lock = fileLock.acquire(`${location}.lock`)
    try {
      const anchor = readAnchor(state, location)
      const current = fs.realpathSync(directory)
      if (anchor.storagePath !== current) {
        demand(!fs.existsSync(anchor.storagePath), 'reenrollment_required', 'Copied installations require explicit clone re-enrollment')
        writeJson(location, { ...anchor, storagePath: current })
      }
    } finally { lock.release() }
  }
  const transaction = (change, { reenroll = false, previousPeerId } = {}) => {
    privateDirectory(directory)
    privateDirectory(anchorDir)
    const lock = fileLock.acquire(path.join(directory, 'state.lock'))
    try {
      let state = readState()
      if (reenroll) {
        demand(state, 'id_conflict', 'There is no installation to re-enroll')
        demand(state.peerId === previousPeerId, 'id_conflict', 'Clone source identity does not match')
        // Preserve all old bindings and trust evidence without activating them.
        const historyFile = path.join(directory, 'history', `${state.peerId}.json`)
        const history = readJson(historyFile)
        demand(!history || same(history, state), 'id_conflict', 'Retired identity history already exists with different state')
        if (!history) writeJson(historyFile, state)
        state = fresh(state)
      } else if (!state) state = fresh(null)
      else assertAnchor(state)
      const before = canonicalJson(state)
      const result = change(state, () => writeJson(file, state))
      demand(!result?.then, 'invalid_contract', 'Identity transactions must be synchronous')
      if (reenroll || !fs.existsSync(file) || before !== canonicalJson(state)) writeJson(file, state)
      return result === undefined ? undefined : copy(result)
    } finally { lock.release() }
  }
  const installation = () => {
    privateDirectory(directory)
    privateDirectory(anchorDir)
    const state = readState()
    if (state && readAnchor(state, anchorFile(state.anchorId)).storagePath === fs.realpathSync(directory)) {
      return publicInstallation(state)
    }
    return transaction(publicInstallation)
  }
  const reenrollClone = ({ previousPeerId }) => {
    uuid(previousPeerId)
    // Check the operator's expected identity without requiring the old anchor.
    return transaction(state => {
      demand(state.retiredPeerIds.at(-1) === previousPeerId, 'id_conflict', 'Clone source identity does not match')
      return publicInstallation(state)
    }, { reenroll: true, previousPeerId })
  }
  return { transaction, installation, reenrollClone }
}

module.exports = { createIdentityState, fail, demand, copy, hash, same, uuid }
