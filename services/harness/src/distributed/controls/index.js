const config = require('../../config')
const store = require('../../store/sessionStore')
const queue = require('../../store/queuedMessageStore')
const { load } = require('../flag')
const { send, followUp, stop, stopAll, isShadow, describe, describeRow } = require('./issuer')
const { register, withDeliveryLock, terminal } = require('./owner')
const { list, answer, pendingFor, mirror } = require('./questions')
const { exportQuestion } = require('./questionContent')
const { step: questionStep } = require('./questionWatch')

// The native queue assigns both message and run IDs. Its persisted
// queuedMessage receipt is the only link to the reserved distributed run.
const advanceQueue = sessionId => {
  const spawn = load('spawn')
  const initial = spawn.ownerFor(sessionId)
  if (!initial) return
  withDeliveryLock(initial.localSessionId, () => {
    const { storage, identities } = load('runtime').services()
    const mapping = spawn.ownerFor(sessionId)
    if (!mapping || mapping.localSessionId !== initial.localSessionId) return
    const { aggregate, localSessionId, target, owner, remoteParent } = mapping
    if (aggregate.activeEffect || !aggregate.data?.followUps?.length) return
    const [head, ...followUps] = aggregate.data.followUps
    const receipt = storage.getReceipt({ issuerPeerId: remoteParent.peerId, commandId: head.commandId })
    if (receipt?.outcome !== 'applied' || receipt.target.sessionId !== sessionId || receipt.effectRunId !== head.runId) return
    const run = store.listRuns(localSessionId, config.writeDir).find(item => item.queuedMessage?.messageId === head.messageId)
    const patch = { data: { ...aggregate.data, followUps } }
    if (run) {
      if (!terminal(aggregate.state)) return
      identities.bindRun({ localSessionId, localRunId: run.id, runId: head.runId })
      patch.runId = head.runId
      patch.state = 'queued'
    } else if (queue.read(localSessionId, config.writeDir).messages.some(message => message.id === head.messageId)) {
      return
    }
    // A cancelled native queue row leaves the previous run untouched.
    const state = { runId: patch.runId || mapping.runId, state: patch.state || aggregate.state }
    storage.commitTransition({ target, owner, expectedRevision: aggregate.revision, patch,
      events: [spawn.ownerEvent({ ...mapping, runId: state.runId }, 'session_state', state,
        { causationId: head.commandId })], recipients: [remoteParent.peerId] })
    if (run) spawn.publishState(spawn.ownerFor(sessionId))
  })
}

const recover = storage => {
  let after = 0
  do {
    const page = storage.listRecoverableEffects({ after, limit: 500 })
    after = page.next
    for (const { command, effectIntent, receipt } of page.items) {
      if (!['stop', 'follow_up', 'answer'].includes(command.type) || effectIntent.state !== 'dispatching' ||
          receipt.reason === 'execution_uncertain') continue
      try {
        withDeliveryLock(effectIntent.native.sessionId, () => {
          const key = { issuerPeerId: command.issuer.peerId, commandId: command.id }
          if (storage.getReceipt(key)?.outcome === 'executing') storage.markUncertain(key)
        })
      } catch {
        process.stderr.write('distributed control recovery deferred\n')
      }
    }
  } while (after !== null)
}

const step = () => {
  const { storage, controlLedger } = load('runtime').services()
  recover(storage)
  for (const sessionId of controlLedger.queuedSessions()) {
    try { advanceQueue(sessionId) } catch {
      process.stderr.write('distributed queued follow-up deferred\n')
    }
  }
}

const registerControls = peers => {
  register(peers)
  peers.registerHandler('event:question', mirror)
}

module.exports = { send, followUp, stop, stopAll, isShadow, describe, describeRow, register: registerControls, step,
  list, answer, pendingFor, exportQuestion, questionStep }
