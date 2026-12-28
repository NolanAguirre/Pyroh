const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const config = require('../../config')
const store = require('../../store/sessionStore')
const paths = require('../../store/paths')
const locks = require('../../store/sessionLock')
const { readJson, writeJson } = require('../../store/jsonFile')
const { demand } = require('../content/manifest')
const { load } = require('../flag')

const locate = event => {
  const { identities, peerId, controlLedger } = load('runtime').services()
  const { parent, child } = event.payload
  const resolve = (kind, id, origin) => {
    const item = identities.resolveEntity(id)
    demand(item?.kind === kind && item.originPeerId === origin, 'Missing result binding', 'wrong_owner')
    return item.localId
  }
  const local = {
    sessionId: resolve('session', child.sessionId, child.peerId),
    runId: resolve('run', child.runId, child.peerId),
    parentSessionId: resolve('session', parent.sessionId, peerId),
    parentRunId: resolve('run', parent.runId, peerId),
  }
  const binding = identities.getRun(local.parentRunId)
  const view = controlLedger.snapshot({ commandId: event.causationId, peerId: child.peerId })
  demand(binding?.localSessionId === local.parentSessionId && isDeepStrictEqual(binding.ref, parent) &&
    binding.owner.peerId === peerId && view?.spawn.target.sessionId === child.sessionId &&
    isDeepStrictEqual(view.spawn.issuer, parent) && view.outcome === 'applied', 'Result parent mismatch', 'wrong_owner')
  local.firstRunId = resolve('run', view.spawn.payload.runId, child.peerId)
  return local
}

const parentStatus = (local, session) => {
  const { parentSessionId, parentRunId } = local
  const parent = store.loadSession(parentSessionId, config.writeDir)
  const run = parent && store.loadRun(parentSessionId, parentRunId, config.writeDir)
  if (!parent || !run) return 'parent_gone'
  const delegation = require('../../harness/delegation')
  const file = path.join(paths.sessionDir(parentSessionId, config.writeDir), 'delegation', parentRunId + '.json')
  const state = readJson(file)
  if (state?.cancelledAt || parent.stopRequestedAt || ['cancelled', 'stopped'].includes(parent.status) ||
      ['cancelled', 'stopped'].includes(run.status)) return 'parent_cancelled'
  if (!session || session.delegationDetached || state?.revokedAt || parent.revokedAt ||
      session.workspaceId !== parent.workspaceId || !delegation.parentAllowed(parentSessionId, parentRunId)) return 'parent_revoked'
}

// The same delivery -> delegation record -> child session lock order is
// used by native collection. Never carry a lock across recovery or HTTPS.
const withMember = (receipt, consume) => {
  const { local, event } = receipt
  const delegation = require('../../harness/delegation')
  const shadow = store.loadSession(local.sessionId, config.writeDir)
  const unavailable = parentStatus(local, shadow)
  if (unavailable) return { unavailable }
  demand(load('spawn').isShadow(shadow) && shadow.parentSessionId === local.parentSessionId &&
    shadow.parentRunId === local.parentRunId && shadow.remote.commandId === event.causationId &&
    shadow.remote.peerId === receipt.ownerPeerId, 'Shadow assignment changed', 'id_conflict')
  return delegation.withDeliveryLock(local.parentSessionId, () => delegation.withChildRecord(shadow, child => {
    const lock = locks.acquire(local.sessionId, config.writeDir, { exclusive: true })
    try {
      const session = store.loadSession(local.sessionId, config.writeDir)
      const reason = parentStatus(local, session)
      if (reason) return { unavailable: reason }
      demand(child.runId === local.firstRunId && child.parentRunId === local.parentRunId &&
        child.parentSessionId === local.parentSessionId && child.dontReturn === event.payload.dontReturn &&
        session.parentSessionId === local.parentSessionId && session.parentRunId === local.parentRunId &&
        session.remote?.commandId === event.causationId && session.remote.peerId === receipt.ownerPeerId &&
        !child.error, 'Child reservation changed', 'id_conflict')
      return consume(session, child)
    } finally { lock.release() }
  }) || { unavailable: 'parent_revoked' }, { nonblock: true })
}

const markPending = receipt => withMember(receipt, session => {
  if (session.remote.reason !== 'content_pending') {
    store.updateSession(session.id, { remote: { ...session.remote, reason: 'content_pending' } }, config.writeDir)
  }
  return {}
})

const project = (receipt, fields) => withMember(receipt, (session, child) => {
  const { local, resultId, event } = receipt
  const file = paths.runFile(session.id, local.runId, config.writeDir)
  // Write the reserved replica ID directly. Native createRun generates a
  // fresh ID and would treat this as a locally executed turn.
  const run = { id: local.runId, sessionId: session.id, parentSessionId: local.parentSessionId,
    parentRunId: local.parentRunId, rootSessionId: session.rootSessionId, lineage: session.lineage,
    depth: session.depth, mode: session.mode, pid: null, remoteResultId: resultId, ...fields }
  const existing = readJson(file)
  demand(!existing || isDeepStrictEqual(existing, run), 'Shadow run identity conflict', 'id_conflict')
  const content = load('content')
  const { storage } = load('runtime').services()
  storage.preparePeerEvent(event)
  content.withResultContent(event, () => {
    if (!existing) writeJson(file, run)
    store.updateSession(session.id, { status: 'idle', remote: { ...session.remote,
      state: event.payload.status, reason: null, resultId, runId: receipt.runId } }, config.writeDir)
  })
  return { nativeResultId: child.resultId }
})

const outcome = receipt => withMember(receipt, (_session, child) => {
  demand(child.resultId === receipt.nativeResultId, 'Native result identity changed', 'id_conflict')
  // The child cache is repairable. Only acknowledge an actual native run
  // receipt, including a committed run that still needs its original launch.
  const run = store.listRuns(receipt.local.parentSessionId, config.writeDir).find(item =>
    item.delegationDelivery?.resultIds?.includes(child.resultId))
  if (!run) return { suppressed: child.delivery?.status === 'suppressed' }
  if (child.result?.latestRunId && child.result.latestRunId !== receipt.local.runId) return { suppressed: true }
  return { continuation: run.id }
})

const description = (session, child, run) => {
  if (child.error || session.delegationDetached) return
  const { remote } = session
  if (remote.reason === 'content_pending') {
    return { done: false, state: 'content_pending', reason: 'content_pending', finalResponse: null, error: null }
  }
  if (run?.endedAt || remote.state !== 'cancelled') return
  // A cancelled spawn has no run. A cancelled *run* still needs its
  // completion, even if the state event arrived on a previous page.
  const { storage, peerId } = load('runtime').services()
  const receipt = storage.getReceipt({ issuerPeerId: peerId, commandId: remote.commandId })
  if (receipt?.outcome === 'applied') return { done: false, state: 'content_pending', reason: 'content_pending' }
}

module.exports = { locate, markPending, project, outcome, description }
