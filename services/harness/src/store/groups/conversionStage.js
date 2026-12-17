const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const { readJson, writeJson } = require('../jsonFile')
const { syncDirectorySync } = require('../storageFs')
const { VERSION, UUID, matches, storagePath } = require('./layout')
const { createReferences } = require('./references')
const { createCache } = require('./relationshipCache')
const { createSources } = require('./relationshipSources')

const digest = state => createHash('sha256').update(JSON.stringify(state)).digest('hex')

// Replay into an unpublished directory. Compare the writer's intended keys
// with a fresh read through the same identity and key validators as live runs.
const stage = ({ owner, state, directory, writeDir, reconcile, sourceHash }) => {
  const file = (...parts) => storagePath(writeDir, path.join(directory, ...parts))
  const data = { version: VERSION, ...owner, state }
  writeJson(file('data.json'), data)
  const refs = createReferences(owner, file, (_, write) => write())
  const expected = new Set()
  const gaps = []
  const gap = (code, fields) => gaps.push({ code, ...fields })
  const sources = createSources(owner.workspaceId, writeDir)
  const outsideWorkspace = id => {
    if (!matches(id, UUID)) return false
    const prior = require('../../harness/epicExecutionStore').get(id)
    return Boolean(prior && prior.workspaceId !== owner.workspaceId)
  }
  reconcile({
    readReference: refs.readReference,
    addReference: (target, entry) => {
      expected.add(entry.key)
      return refs.addReference(target, entry)
    },
    removeReference: (target, key) => {
      expected.delete(key)
      return refs.removeReference(target, key)
    },
  }, state, writeDir, { gap, outsideWorkspace })

  const actual = new Set()
  for (const { target, entries } of refs.listReferences()) {
    if (!sources.exists(target)) gap('missing_target', { target })
    for (const entry of entries) {
      actual.add(entry.key)
      if (entry.runId && entry.kind !== 'reservation' && !sources.exists({ ...target, runId: entry.runId })) {
        gap('missing_turn', { sessionId: target.id, runId: entry.runId, role: entry.role })
      }
    }
  }
  if (!isDeepStrictEqual(readJson(file('data.json')), data) || !isDeepStrictEqual(actual, expected)) {
    throw new Error('Staged group differs from source state or references')
  }
  // Keep provenance separate from mutable state. A resumed run may have
  // advanced before an interrupted conversion gets to retire the old file.
  const receipt = { version: VERSION, ...owner, sourceHash, references: actual.size, gaps }
  writeJson(file('conversion.json'), receipt)
  syncDirectorySync(directory)
  return receipt
}

const publish = ({ owner, group, locked, state, source, writeDir, reconcile }) => {
  const destination = path.dirname(group.dataFile())
  const parent = path.dirname(destination)
  const sourceHash = digest(state)
  const cache = createCache(owner.workspaceId, writeDir)
  // withLock may have just created both groups/ and its type directory.
  // Persist their directory entries before the flat source can be removed.
  const syncPublication = () => {
    syncDirectorySync(parent)
    syncDirectorySync(path.dirname(parent))
    syncDirectorySync(path.dirname(path.dirname(parent)))
  }
  if (locked.read()) {
    const receipt = readJson(storagePath(writeDir, path.join(destination, 'conversion.json')))
    if (receipt?.version !== VERSION || receipt.workspaceId !== owner.workspaceId ||
        receipt.type !== owner.type || receipt.id !== owner.id || receipt.sourceHash !== sourceHash) {
      throw new Error('Published group does not match legacy source')
    }
    syncPublication()
    cache.refresh({ node: owner })
    return receipt
  }

  // The group lock lives outside both directories. Only discard private
  // staging data left by a previous pass, never an existing destination.
  const directory = storagePath(writeDir, path.join(parent, `.${owner.id}.converting`))
  fs.rmSync(directory, { recursive: true, force: true })
  fs.mkdirSync(directory)
  try {
    const receipt = stage({ owner, state, directory, writeDir, reconcile, sourceHash })
    if (!isDeepStrictEqual(readJson(source), state)) throw new Error('Legacy run changed while staging')
    if (fs.existsSync(destination)) throw new Error('Group destination is occupied')
    const finish = cache.begin({ node: owner })
    try {
      fs.renameSync(directory, destination)
      syncPublication()
    } finally { finish() }
    return receipt
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

module.exports = { publish }
