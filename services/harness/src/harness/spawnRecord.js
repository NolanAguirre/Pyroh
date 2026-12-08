const path = require('node:path')
const config = require('../config')
const paths = require('../store/paths')
const fileLock = require('../store/fileLock')
const { readJson, writeJson } = require('../store/jsonFile')
const { validateRequest, failure, serializeError } = require('./spawnProtocol')
const { same, demand } = require('../distributed/storage/state')

const receiptFile = (sessionId, requestId, writeDir = config.writeDir) =>
  path.join(paths.sessionDir(sessionId, writeDir), 'spawn-receipts', `${requestId}.json`)

const readReceipt = (request, writeDir = config.writeDir) => {
  validateRequest(request)
  const current = readJson(path.join(paths.sessionDir(request.sessionId, writeDir), 'spawn-request.json'))
  if (current?.requestId === request.requestId) return current
  return readJson(receiptFile(request.sessionId, request.requestId, writeDir))
}

// A single receipt per session fences late requests and resolves lost replies.
const withRecord = (request, callback) => {
  validateRequest(request)
  const file = path.join(paths.sessionDir(request.sessionId, config.writeDir), 'spawn-request.json')
  const lock = fileLock.acquire(`${file}.lock`, { timeout: 5000 })
  try {
    const current = readJson(file)
    const historical = current?.requestId !== request.requestId && readJson(receiptFile(request.sessionId, request.requestId))
    return callback(historical || current, record => {
      demand(record.requestId === request.requestId && record.sessionId === request.sessionId, 'Native spawn receipt changed identity', 'id_conflict')
      demand(!historical, 'A superseded spawn receipt cannot dispatch again', 'id_conflict')
      const previous = readJson(file)
      if (previous?.requestId === record.requestId && previous.reply) {
        demand(same(previous, record), 'Native terminal receipt is immutable', 'id_conflict')
        return previous
      }
      if (previous && previous.requestId !== record.requestId) {
        // The current file is authoritative until replacement commits. Its
        // archived receipt can answer old requests but cannot launch them.
        writeJson(receiptFile(previous.sessionId, previous.requestId), {
          ...previous, ...(previous.reply || previous.state === 'launching' ? {} : { state: 'cancelled',
            reply: { version: previous.version, requestId: previous.requestId, sessionId: previous.sessionId, ok: false,
              error: serializeError(failure('Agent spawn request was superseded', 'SPAWN_EXPIRED', 409)) } }),
        })
      }
      return writeJson(file, record)
    })
  } finally { lock.release() }
}

module.exports = { withRecord, readReceipt }
