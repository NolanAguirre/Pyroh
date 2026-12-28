const config = require('../../config')
const store = require('../../store/sessionStore')
const { load } = require('../flag')
const { withLaunchLock, ownerFor, ownerEvent } = require('./owners')

const finished = new Set(['completed', 'cancelled', 'failed', 'interrupted'])

const runState = ({ session, localSessionId, localRunId }) => {
  const run = store.loadRun(localSessionId, localRunId, config.writeDir)
  if (!run || run.sessionId !== localSessionId || run.id !== localRunId) return null
  if (run.endedAt) {
    if (['completed', 'finished'].includes(run.status)) return 'completed'
    if (['cancelled', 'stopped'].includes(run.status)) return 'cancelled'
    if (run.status === 'interrupted') return 'interrupted'
    return 'failed'
  }
  if (session.status === 'awaiting_input' || require('../../store/questionStore').listQuestions(localSessionId, config.writeDir)
    .some(question => question.runId === localRunId && question.status === 'pending')) return 'waiting'
  return run.status === 'running' ? 'executing' : null
}

const publishState = (mapping, { force = false, causationId } = {}) => {
  const { aggregate, runId, owner, target, protocol, remoteParent } = mapping
  if (aggregate.runId !== runId || aggregate.activeEffect) return
  if (finished.has(aggregate.state) && !force) return
  const state = finished.has(aggregate.state) ? aggregate.state : runState(mapping)
  if (!state || state === aggregate.state && !force) return
  const patch = { state, runId }
  return load('runtime').services().storage.commitTransition({
    target, owner, protocol, expectedRevision: aggregate.revision, patch,
    events: [ownerEvent(mapping, 'session_state', patch, { causationId })], recipients: [remoteParent.peerId],
  })
}

// Peer dispatch intentionally skips dispatching entries. If their process
// died after the checkpoint there may be no session or native proof at all.
// The same per-session lease excludes a still-live dispatcher on another tick.
const recoverLaunches = storage => {
  let after = 0
  do {
    const page = storage.listRecoverableEffects({ after, limit: 500 })
    after = page.next
    for (const { command, receipt, effectIntent } of page.items) {
      if (command.type !== 'spawn' || effectIntent.kind !== 'remote_spawn' ||
          effectIntent.state !== 'dispatching' || receipt.reason === 'execution_uncertain') continue
      try {
        withLaunchLock(command.target.sessionId, () => {
          const key = { issuerPeerId: command.issuer.peerId, commandId: command.id }
          if (storage.getReceipt(key)?.outcome === 'executing') storage.markUncertain(key)
        })
      } catch (error) {
        if (error.code !== 'LOCK_BUSY') process.stderr.write('distributed spawn recovery deferred\n')
      }
    }
  } while (after !== null)
}

const step = () => {
  const { storage, spawnLedger } = load('runtime').services()
  recoverLaunches(storage)
  for (const sessionId of spawnLedger.watchable()) {
    try {
      const mapping = ownerFor(sessionId)
      if (mapping) publishState(mapping)
    } catch {
      process.stderr.write('distributed spawn state deferred\n')
    }
  }
}

module.exports = { step, publishState }
