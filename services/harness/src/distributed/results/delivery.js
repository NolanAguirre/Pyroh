const { randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const { load } = require('../flag')
const { demand } = require('../content/manifest')
const { resultDeliveryKey } = require('../contracts')
const { save } = require('./receipts')
const { outcome } = require('./shadow')

const suppress = (receipt, reason) => save(receipt, { phase: 'ack_pending', status: 'suppressed', reason })

const recover = async receipt => {
  const { parentSessionId } = receipt.local
  const before = outcome(receipt)
  if (before.unavailable) return suppress(receipt, before.unavailable)
  // Always repair the native queue after projection, even when the previous
  // process committed a continuation but never reconciled its child cache.
  await require('../../harness/delegation').recover({ sessionIds: [parentSessionId] })
  const result = outcome(receipt)
  if (result.unavailable || result.suppressed) return suppress(receipt, result.unavailable || 'result_suppressed')
  if (!result.continuation) return
  save(receipt, { phase: 'ack_pending', status: 'delivered', reason: 'none', continuation: result.continuation })
}

const acknowledge = receipt => {
  const { local, event, status, resultId } = receipt
  const { child, parent, content } = event.payload
  const { storage, identities } = load('runtime').services()
  // Completion application is a separate inbox commit. An acknowledgement
  // must be replayable against that durable result on both peers.
  const recorded = storage.getResult(resultId)
  if (!recorded) return
  demand(isDeepStrictEqual(recorded.result, event.payload), 'Applied result conflict', 'id_conflict')
  if (!receipt.ack) {
    const workspaceAlias = storage.getTransfer(content.manifestId).request.targetAlias
    const aggregate = storage.bindAggregate({ localSessionId: local.parentSessionId, runId: parent.runId, workspaceAlias })
    demand(aggregate.target.sessionId === parent.sessionId && aggregate.owner.peerId === parent.peerId,
      'Parent owner changed', 'wrong_owner')
    const continuationRunId = receipt.continuation ? identities.bindRun({
      localSessionId: local.parentSessionId, localRunId: receipt.continuation,
    }).ref.runId : null
    const reason = status === 'delivered' ? 'none' : receipt.reason === 'parent_cancelled' ? 'cancel_intent' : 'result_suppressed'
    const ack = { protocol: event.protocol, kind: 'event', type: 'parent_delivery', id: randomUUID(),
      correlationId: event.correlationId, causationId: event.id, issuer: parent, target: { ...parent, workspaceAlias },
      owner: aggregate.owner, ancestry: aggregate.ancestry, native: null, syncBoundary: null, occurredAt: Date.now(),
      payload: { resultId, child, parent, state: status, continuationRunId, reason } }
    save(receipt, { ack })
  }
  storage.recordParentDelivery(receipt.ack)
  save(receipt, { phase: 'acknowledged' })
}

const receiveDelivery = event => {
  const { storage } = load('runtime').services()
  const recorded = storage.getResult(event.payload.resultId)
  demand(recorded?.eventId === event.causationId && isDeepStrictEqual(recorded.result.parent, event.payload.parent) &&
    isDeepStrictEqual(recorded.result.child, event.payload.child), 'Unexpected parent receipt', 'id_conflict')
  // The durable peer inbox retains the acknowledgement. Its application
  // updates replica data only, with no command or native side effect.
  const aggregate = storage.getAggregate(event)
  return { data: { ...aggregate?.data, parentDelivery: { key: resultDeliveryKey(recorded.result), ...event.payload } } }
}

module.exports = { recover, suppress, acknowledge, receiveDelivery }
