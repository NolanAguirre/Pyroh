const fs = require('node:fs')
const path = require('node:path')
const config = require('../../config')
const paths = require('../../store/paths')
const fileLock = require('../../store/fileLock')
const sessionLock = require('../../store/sessionLock')
const { readJson, writeJson } = require('../../store/jsonFile')
const { validateContract, contentDigest } = require('../contracts')
const { demand, same, copy, keyOf } = require('./state')
const { appendEvents } = require('./journal')
const { fenceEnvelope } = require('./fence')

const withNativeRecordLock = (file, change) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const lease = fileLock.acquire(`${file}.lifecycle.lock`, { timeout: 5000 })
  try { return change() } finally { lease.release() }
}

// Native records are the commit evidence. Staged files are delivery indexes,
// never an independent source of accepted transitions. Full metadata embedded
// in new records lets recovery rebuild an index without inventing an event ID.
const nativeEntry = event => ({ eventId: event.eventId, sequence: event.sequence, type: event.type, at: event.at, event })
const stageNativeEvent = ({ file, event, writeDir = config.writeDir, kind }) => {
  const directory = path.join(writeDir, `${kind}-lifecycle`, event.storageKey)
  const staged = path.join(directory, `${event.eventId}.json`)
  const existing = readJson(staged)
  demand(!existing || same(existing.event, event), 'Native staged event changed', 'id_conflict')
  if (!existing) writeJson(staged, { ...(kind === 'run' ? { file: path.resolve(file) } : {}), event, queuedAt: Date.now() })
}
const recoverNativeOutbox = ({ file, record, writeDir = config.writeDir, kind }) => {
  for (const entry of record?.lifecycleEvents || []) {
    if (entry.event && !entry.transportAcknowledgedAt && !entry.distributedRoute) {
      stageNativeEvent({ file, event: entry.event, writeDir, kind })
    }
  }
  return record
}

const createNativeBridge = ({ transaction, writeDir, identities }) => {
  const bridgeNativeEvent = ({ kind, file, event, envelope, recipients }) => {
    demand(['run', 'question'].includes(kind), 'Unknown native lifecycle kind')
    validateContract('localId', event.sessionId)
    validateContract('uuid', event.eventId)
    const root = path.resolve(paths.sessionDir(event.sessionId, writeDir))
    const resolved = path.resolve(file)
    const relative = path.relative(root, resolved)
    demand(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Native receipt is outside its session')
    demand(envelope.native?.eventId === event.eventId && envelope.id === event.eventId &&
      envelope.native.sessionId === event.sessionId && envelope.native.sequence === event.sequence && envelope.native.type === event.type &&
      envelope.native.runId === (event.runId || null) && envelope.native.questionId === (event.questionId || null) &&
      envelope.native.protocol === `native_${kind}_lifecycle_v1`, 'Native event identity changed', 'id_conflict')
    const binding = identities.getSession(event.sessionId)
    demand(binding && binding.ref.sessionId === envelope.target.sessionId && binding.ref.workspaceId === envelope.target.workspaceId &&
      same(binding.owner, envelope.owner) && same(binding.ancestry, envelope.ancestry), 'Native session binding changed', 'id_conflict')
    const directory = path.join(writeDir, `${kind}-lifecycle`, event.storageKey)
    const publisher = fileLock.acquire(path.join(directory, 'publish.lock'), { timeout: 5000 })
    let lease
    let recordLease
    try {
      if (kind === 'question') lease = fileLock.acquire(`${file}.lock`, { timeout: 5000 })
      else if (!sessionLock.holds(event.sessionId, writeDir)) lease = sessionLock.acquire(event.sessionId, writeDir, { exclusive: true })
      if (kind === 'run') recordLease = fileLock.acquire(`${file}.lifecycle.lock`, { timeout: 5000 })
      const record = readJson(file)
      const entry = record?.lifecycleEvents?.find(item => item.eventId === event.eventId)
      demand(entry && entry.sequence === event.sequence && entry.type === event.type && entry.at === event.at, 'Native record does not prove commit', 'replay_unavailable')
      demand(entry.event || entry.distributedRoute, 'Legacy delivery uncertainty requires explicit migration reconciliation', 'execution_uncertain')
      demand(!entry.event || same(entry.event, event), 'Native committed event changed', 'id_conflict')
      // Native per-run/question counters never allocate the aggregate sequence.
      const { sequence, ...template } = envelope
      const route = { envelope: copy(template), recipients: [...new Set(recipients)].sort() }
      const staged = readJson(path.join(directory, `${event.eventId}.json`))
      const committed = transaction(state => {
        const previous = state.nativeEvents[event.eventId]
        const digest = contentDigest({ event, route })
        if (previous) {
          demand(previous.sha256 === digest, 'Native event mapping changed', 'id_conflict')
          return previous
        }
        fenceEnvelope(state, route.envelope)
        if (!entry.distributedRoute) {
          demand(staged && same(staged.event, event) && !entry.transportAcknowledgedAt && !entry.nativeDeliveryStartedAt,
            'A published native event cannot also enter distributed delivery', 'id_conflict')
          // Keep the ownership fence through the native route-intent write.
          // A crash before the lifecycle commit leaves this recoverable intent.
          entry.distributedRoute = route
          writeJson(file, record)
        } else demand(same(entry.distributedRoute, route), 'Native event route changed', 'id_conflict')
        const [committed] = appendEvents(state, [route.envelope], recipients, Date.now())
        return state.nativeEvents[event.eventId] = { eventId: event.eventId, sha256: digest, aggregate: keyOf(committed),
          sequence: committed.sequence, nativeFile: resolved, nativeKind: kind }
      })
      fs.rmSync(path.join(directory, `${event.eventId}.json`), { force: true })
      return committed
    } finally {
      recordLease?.release()
      lease?.release()
      publisher.release()
    }
  }
  return { bridgeNativeEvent }
}

module.exports = { nativeEntry, stageNativeEvent, recoverNativeOutbox, withNativeRecordLock, createNativeBridge }
