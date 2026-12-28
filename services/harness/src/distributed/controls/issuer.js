const { randomUUID } = require('node:crypto')
const config = require('../../config')
const store = require('../../store/sessionStore')
const { PROTOCOL, DEFAULTS, canonicalJson, validateContract, contractError } = require('../contracts')
const { load } = require('../flag')
const input = require('./input')

const finished = state => ['completed', 'failed', 'interrupted', 'cancelled', 'expired', 'rejected'].includes(state)
const isShadow = session => !session?.delegationDetached && load('spawn')?.isShadow(session)
const shadow = child => {
  const session = child.sessionId && store.loadSession(child.sessionId, config.writeDir)
  return isShadow(session) ? session : null
}

const destination = (session, view, type) => {
  const { identities } = load('runtime').services()
  const { spawn } = view
  const target = identities.resolveTarget({ alias: session.remote.alias,
    localWorkspaceId: session.workspaceId, operation: type })
  const entity = identities.resolveEntity(spawn.target.sessionId)
  const parent = identities.getRun(session.parentRunId)
  if (entity?.localId !== session.id || entity.kind !== 'session' || entity.originPeerId !== target.peerId ||
      parent?.localSessionId !== session.parentSessionId || parent.ref.runId !== spawn.issuer.runId ||
      parent.ref.sessionId !== spawn.issuer.sessionId || target.peerId !== spawn.owner.peerId ||
      target.workspaceId !== spawn.target.workspaceId || target.workspaceAlias !== spawn.target.workspaceAlias ||
      target.issuerWorkspaceId !== spawn.issuer.workspaceId) {
    throw contractError('Remote child assignment changed', 'workspace_denied')
  }
}

const prepareSubmission = (session, view, type, payload, bodyBytes = 0) => {
  const { spawn, state, runId, pending } = view
  if (type === 'stop' && finished(state)) return null
  destination(session, view, type)
  const issuedAt = Date.now()
  if (type !== 'follow_up') {
    const previous = pending.find(item => item.type === type && item.runId === runId && item.expiresAt > issuedAt &&
      (type !== 'answer' || item.questionId === payload.questionId))
    if (previous && type === 'answer') throw contractError('Answer already submitted', 'answer_pending')
    if (previous) return () => previous.receipt
  }
  const { issuer, owner, ancestry, correlationId } = spawn
  const command = validateContract('command', {
    protocol: PROTOCOL, kind: 'command', type, id: randomUUID(), correlationId, causationId: spawn.id,
    issuer, owner, ancestry, target: { ...spawn.target, runId },
    expected: { epoch: owner.epoch, state: type === 'status' ? null :
      ['pending', 'accepted'].includes(state) ? 'executing' : state },
    issuedAt, expiresAt: issuedAt + DEFAULTS.commandTtlMs[type], native: null, syncBoundary: null,
    payload: type === 'stop' ? { runId } : payload,
  })
  if (type === 'answer' && Buffer.byteLength(canonicalJson(command)) + bodyBytes > DEFAULTS.maxEnvelopeBytes) {
    throw contractError('Answer exceeds the command size limit', 'answer_too_large')
  }
  return () => {
    const { identities, storage } = load('runtime').services()
    if (type === 'answer') destination(session, view, type)
    if (type === 'follow_up' || type === 'answer') identities.grantCommandContent(command)
    return storage.submitCommand({ command, recipients: [owner.peerId] })
  }
}

const send = (child, type, payload = {}) => {
  const session = shadow(child)
  if (!session || !['stop', 'status', 'follow_up'].includes(type)) {
    throw contractError('Expected a remote delegation control')
  }
  const view = load('runtime').services().controlLedger.snapshot(session.remote)
  if (!view || finished(view.outcome)) {
    if (type === 'follow_up') throw contractError('Remote spawn unavailable', 'stale_state')
    return null
  }
  const submit = prepareSubmission(session, view, type, payload)
  return submit ? submit() : null
}

const followUp = async (child, text) => {
  const session = shadow(child)
  if (!session) throw contractError('Expected a remote delegation child')
  const { identities, peerId, controlLedger } = load('runtime').services()
  const view = controlLedger.snapshot(session.remote)
  if (!view) throw contractError('Remote spawn unavailable', 'replay_unavailable')
  destination(session, view, 'follow_up')
  const ref = await input.prepare(peerId, text)
  const run = identities.ensureEntity({ kind: 'run', localId: store.genId('r'), originPeerId: session.remote.peerId })
  return send(child, 'follow_up', { runId: run.distributedId, execution: view.spawn.payload.execution, input: ref })
}

// The caller holds the parent record lock. A stop cannot race a shadow
// result into a local cancellation. Never call Harness.stop on this peer.
const stop = child => {
  const session = shadow(child)
  if (!session) return false
  require('../../harness/delegation').withChildRecord(session, (member, save) => {
    const current = shadow(member)
    if (!current || member.runId !== child.runId || current.remote.commandId !== session.remote.commandId) {
      throw contractError('Remote child changed', 'stale_state')
    }
    const receipt = send(member, 'stop')
    // An interrupted issuer with no submitted spawn is handled by spawn.recover.
    const { storage, peerId } = load('runtime').services()
    const unsubmitted = current.remote.state === 'pending' &&
      !storage.getReceipt({ issuerPeerId: peerId, commandId: current.remote.commandId })
    if (receipt || unsubmitted) {
      member.cancelRequestedAt ||= Date.now()
      save()
    }
  })
  return true
}

// Harness.stop recursively visits children during synchronous native dispatch.
// Submit descendant commands only after dispatch releases identity and storage.
const createBatchStops = () => {
  let deferred = null
  const stopAll = children => {
    if (deferred) {
      deferred.push(...children)
      return
    }
    let failure
    for (const child of children) {
      try { stop(child) } catch (error) { failure ||= error }
    }
    if (failure) throw failure
  }
  const deferStops = action => {
    if (deferred) return action()
    deferred = []
    try { return action() } finally {
      const children = deferred
      deferred = null
      stopAll(children)
    }
  }
  return { stopAll, deferStops }
}

const { stopAll, deferStops } = createBatchStops()

const describe = (child, result, refresh) => {
  const session = shadow(child)
  if (!session) return result
  const { remote } = session
  const { controlLedger, identities } = load('runtime').services()
  if (refresh) send(child, 'status')
  const view = controlLedger.snapshot(remote)
  const state = view?.state || remote.state
  const pending = [...new Set(view?.pending.map(item => item.type) || [])]
  const current = view && view.runId !== view.spawn.payload.runId && identities.resolveEntity(view.runId)
  const newer = current?.kind === 'run' && current.originPeerId === remote.peerId && current.localId !== result.latestRunId
  // State can arrive before the result. Delivery still waits for the
  // finished shadow run and its content, even after a terminal state event.
  return { ...result, ...(!result.done && !result.error ? { state } : {}),
    ...(state !== 'waiting' && { pendingQuestions: [] }),
    ...(newer && { latestRunId: current.localId, state, done: false, error: null, finalResponse: null }),
    remote: { ...remote, state, freshAt: view?.freshAt ?? null, pending } }
}

module.exports = { send, followUp, stop, stopAll, deferStops, isShadow, describe, prepareSubmission }
