const fs = require('node:fs')
const path = require('node:path')
const config = require('../../config')
const fileLock = require('../../store/fileLock')
const { readJson, writeJson } = require('../../store/jsonFile')
const { contentDigest, resultDeliveryKey, validateContract } = require('../contracts')
const { demand } = require('../content/manifest')

const directory = path.join(config.writeDir, 'distributed', 'results')
const fileFor = id => path.join(directory, validateContract('uuid', id) + '.json')
const save = (receipt, patch) => {
  const next = { ...receipt, ...patch, updatedAt: Date.now() }
  writeJson(fileFor(receipt.resultId), next)
  Object.assign(receipt, next)
}

// Two immutable bindings prevent both reused result IDs and a second ID
// for the same run. A retry repairs an interrupted reservation before any
// content or native record is touched.
const withReceipt = async (event, consume) => {
  const { resultId, child } = event.payload
  const file = fileFor(resultId)
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const lock = fileLock.acquire(file + '.lock', { nonblock: true })
  try {
    const key = resultDeliveryKey(event.payload)
    const digest = contentDigest(event)
    const receipt = readJson(file) || { key, resultId, ownerPeerId: event.owner.peerId,
      sessionId: child.sessionId, runId: child.runId, event, digest, phase: 'content_pending',
      reason: 'content_pending', receivedAt: Date.now() }
    demand(receipt.digest === digest && contentDigest(receipt.event) === digest &&
      receipt.ownerPeerId === event.owner.peerId && receipt.sessionId === child.sessionId &&
      receipt.runId === child.runId && receipt.key === key && receipt.resultId === resultId,
    'Conflicting result receipt', 'id_conflict')
    const index = path.join(directory, 'run-' + validateContract('uuid', child.runId) + '.json')
    const lease = fileLock.acquire(index + '.lock', { nonblock: true })
    try {
      const previous = readJson(index)
      demand(!previous || previous.digest === digest && previous.resultId === resultId,
        'Run already has a result', 'id_conflict')
      if (!previous) writeJson(index, { resultId, digest })
      if (!receipt.updatedAt) save(receipt, {})
    } finally { lease.release() }
    return await consume(receipt)
  } finally { lock.release() }
}

const unfinished = () => {
  let names
  try { names = fs.readdirSync(directory) } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  return names.filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).map(name => readJson(path.join(directory, name)))
    .filter(item => item && item.phase !== 'acknowledged')
}

module.exports = { save, withReceipt, unfinished }
