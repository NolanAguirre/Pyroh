const { constants } = require('node:buffer')
const { isDeepStrictEqual } = require('node:util')
const { load } = require('../flag')
const { demand } = require('../content/manifest')
const { resultDeliveryKey } = require('../contracts')
const { statusOf } = require('./export')

const readFile = async entry => {
  demand(entry.byteLength <= constants.MAX_STRING_LENGTH, 'Result exceeds native string limit')
  const bytes = await require('../content/transfers').readBlob(entry.sha256, entry.byteLength)
  demand(bytes.length === entry.byteLength, 'Result size changed')
  return JSON.parse(bytes.toString('utf8'))
}

const readResult = async event => {
  const content = load('content')
  const transfer = content.withResultContent(event, current => current)
  const { entries } = await require('../content/transfers').documentFor(transfer)
  const result = await readFile(entries.find(item => item.relativePath === 'result.json'))
  let metadata = result
  if (event.syncBoundary) {
    metadata = await readFile(entries.find(item => item.relativePath === 'metadata.json'))
    const { exported } = metadata
    const { checkpoint } = exported
    demand(result.sessionId === exported.sessionId && result.runId === exported.runId &&
      result.endedAt === metadata.endedAt && result.status === metadata.status &&
      String(checkpoint.seq) === event.syncBoundary.transcriptThrough &&
      checkpoint.bytes === entries[0].byteLength && checkpoint.sha256 === entries[0].sha256 &&
      isDeepStrictEqual(exported.entries, entries.slice(0, 2).map(item =>
        ({ name: item.relativePath, bytes: item.byteLength, sha256: item.sha256 }))), 'Export checkpoint mismatch')
  }
  const { status, usage, startedAt, endedAt, durationMs } = metadata
  demand(metadata.key === resultDeliveryKey(event.payload) && metadata.resultId === event.payload.resultId &&
    isDeepStrictEqual(metadata.child, event.payload.child) &&
    ['completed', 'finished', 'failed', 'cancelled', 'stopped', 'error', 'interrupted', 'disconnected'].includes(status) &&
    statusOf(status) === event.payload.status && endedAt === event.payload.completedAt && endedAt > 0 &&
    Number.isSafeInteger(startedAt) && startedAt >= 0 && Number.isFinite(durationMs) && durationMs >= 0 &&
    Object.hasOwn(result, 'result') && Object.hasOwn(result, 'error') && Object.hasOwn(metadata, 'usage'),
  'Result does not match completion')
  return { status, usage, startedAt, endedAt, durationMs, result: result.result, error: result.error }
}

module.exports = { readResult }
