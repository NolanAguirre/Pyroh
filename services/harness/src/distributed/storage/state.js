const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const fileLock = require('../../store/fileLock')
const paths = require('../../store/paths')
const { readJson, writeJson } = require('../../store/jsonFile')
const { isWindows, syncDirectorySync } = require('../../store/storageFs')
const { canonicalJson, validateContract, aggregateKey, contractError } = require('../contracts')

const demand = (condition, message, code = 'invalid_contract') => {
  if (!condition) throw contractError(message, code)
}
const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
const same = (a, b) => canonicalJson(a) === canonicalJson(b)
const keyOf = value => aggregateKey({ peerId: value.owner.peerId, sessionId: value.target.sessionId, epoch: value.owner.epoch })
const cursorKey = cursor => aggregateKey({ peerId: cursor.ownerPeerId, sessionId: cursor.sessionId, epoch: cursor.epoch })
const cursorOf = (value, sequence) => ({ ownerPeerId: value.owner.peerId, sessionId: value.target.sessionId, epoch: value.owner.epoch, sequence })
const commandFloorKey = command => `${command.issuer.peerId}:${command.target.peerId}:${command.target.workspaceId}`
const page = (values, { after = 0, limit = 100 } = {}) => {
  demand(Number.isSafeInteger(after) && after >= 0 && Number.isSafeInteger(limit) && limit > 0 && limit <= 500, 'Invalid storage page')
  const items = values.slice(after, after + limit)
  return { items, next: after + items.length < values.length ? after + items.length : null }
}
const fresh = peerId => ({ version: 1, peerId, revision: 0, aggregates: {}, commands: {}, events: {}, inbox: {},
  outbox: {}, cursors: {}, floors: {}, commandFloors: {}, snapshots: {}, cancellations: {}, results: {},
  deliveries: {}, transfers: {}, nativeEvents: {}, reservations: {}, commandTombstones: {}, ownership: {},
  ownershipHandoffs: {}, ownershipOutbox: {}, ownershipCheckpoints: {}, ownershipBindings: {} })

// One rename is the commit point for journals, receipts, state and outbox.
// No native/remote side effects belong in transaction callbacks. checkpoint is
// reserved for dispatch: persist its uncertain intent BEFORE calling the driver.
const createStorageState = ({ writeDir, peerId, maxBytes = 67108864 }) => {
  validateContract('uuid', peerId)
  demand(Number.isSafeInteger(maxBytes) && maxBytes > 0, 'Invalid storage capacity')
  const directory = paths.distributedStorageDir(writeDir)
  const file = paths.distributedStorageFile(writeDir)
  let active = null
  const assertOutsideTransaction = () => demand(!active, 'Identity cannot be reentered under the storage fence', 'owner_busy')
  const transaction = change => {
    demand(typeof change === 'function' && change.constructor.name !== 'AsyncFunction', 'Storage callbacks must be synchronous')
    if (active) {
      demand(active.join, 'Recursive storage transaction is not allowed', 'owner_busy')
      try {
        const result = change(active.state, active.checkpoint)
        demand(!result?.then, 'Storage callbacks must be synchronous')
        return copy(result)
      } catch (error) {
        active.failed = error
        throw error
      }
    }
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    if (!isWindows) fs.chmodSync(directory, 0o700)
    // Persist newly created directory entries as well as the state file.
    for (const dir of [directory, path.dirname(directory), path.dirname(path.dirname(directory))]) {
      syncDirectorySync(dir)
    }
    const lease = fileLock.acquire(path.join(directory, 'state.lock'), { timeout: 5000 })
    try {
      const existing = readJson(file)
      const state = existing || fresh(peerId)
      demand(state.version === 1 && state.peerId === peerId, 'Storage belongs to another installation or version', 'id_conflict')
      let before = canonicalJson(state)
      let outboxIds = new Set(Object.keys(state.outbox))
      for (const name of ['ownership', 'ownershipHandoffs', 'ownershipOutbox', 'ownershipCheckpoints', 'ownershipBindings', 'commandTombstones']) state[name] ||= {}
      const checkpoint = () => {
        if (active.failed) throw active.failed
        active.fences.forEach(check => check(state))
        state.revision += 1
        // Capacity rejects the entire new transaction. Never evict pending work.
        demand(Buffer.byteLength(JSON.stringify(state, null, 2)) <= maxBytes, 'Durable storage capacity exhausted', 'storage_full')
        writeJson(file, state)
        const ids = Object.keys(state.outbox)
        if (ids.some(id => !outboxIds.has(id))) require('../../harness/agentEvents').notifyWork('outbox', writeDir)
        outboxIds = new Set(ids)
        before = canonicalJson(state)
      }
      active = { state, checkpoint, join: false, fences: [], failed: null }
      const result = change(state, checkpoint)
      demand(!result?.then, 'Storage callbacks must be synchronous')
      if (active.failed) throw active.failed
      active.fences.forEach(check => check(state))
      if (!existing || before !== canonicalJson(state)) checkpoint()
      return copy(result)
    } finally {
      active = null
      lease.release()
    }
  }
  // Only this explicit synchronous scope may join storage-only APIs into one
  // commit. Identity APIs are forbidden here. Dispatch must already have its
  // durable native intent, as in dispatchEffect, before an external effect.
  const fencedTransaction = (check, commit) => {
    demand(typeof commit === 'function' && commit.constructor.name !== 'AsyncFunction', 'A synchronous fenced commit is required')
    return transaction(state => {
      check(state)
      active.fences.push(check)
      const joined = active.join
      active.join = true
      try { return commit() } finally { active.join = joined }
    })
  }
  return { transaction, fencedTransaction, assertOutsideTransaction, peerId, writeDir }
}

const putOutbox = (state, envelope, recipients, now) => {
  demand(Array.isArray(recipients), 'Explicit outbox recipients required')
  recipients.forEach(peerId => validateContract('uuid', peerId))
  const id = `${envelope.kind}:${envelope.issuer.peerId}:${envelope.id}`
  const existing = state.outbox[id]
  if (existing) {
    demand(same(existing.envelope, envelope) && same(existing.recipients, [...new Set(recipients)].sort()), 'Outbox identity conflict', 'id_conflict')
    return existing
  }
  const item = { id, envelope: copy(envelope), recipients: [...new Set(recipients)].sort(),
    transportReceipts: {}, applicationReceipts: {}, createdAt: now }
  state.outbox[id] = item
  return item
}

module.exports = { createStorageState, demand, copy, same, keyOf, cursorKey, cursorOf, commandFloorKey, page, putOutbox, randomUUID }
