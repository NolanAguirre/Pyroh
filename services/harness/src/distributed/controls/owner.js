const { isDeepStrictEqual } = require('node:util')
const config = require('../../config')
const store = require('../../store/sessionStore')
const { PROTOCOL, TERMINAL_OUTCOMES, contractError, validateContract } = require('../contracts')
const { load } = require('../flag')
const input = require('./input')
const { apply, nativeReceipt } = require('./native')
const { deferStops } = require('./issuer')
const { applyAnswer, answerReceipt, answerTarget } = require('./answer')
const { readAnswer } = require('./questionContent')

const terminal = state => ['completed', 'failed', 'interrupted', 'cancelled'].includes(state)
const withDeliveryLock = (id, action) => require('../../harness/delegation').withDeliveryLock(id, action, { nonblock: true })

const handle = async (command, key) => {
  const { peerId, storage, identities, controlLedger } = load('runtime').services()
  const spawn = load('spawn')
  validateContract('command', command)
  if (command.id !== key.commandId || command.issuer.peerId !== key.issuerPeerId ||
      command.target.sessionId !== key.sessionId || !isDeepStrictEqual(command.protocol, PROTOCOL)) {
    throw contractError('Mismatched control command', 'id_conflict')
  }
  if (command.owner.peerId !== peerId) throw contractError('Wrong control owner', 'wrong_owner')
  load('ownership').assertLocalOwner(key.sessionId, command.expected.epoch)
  const receipt = storage.getReceipt(key)
  if (TERMINAL_OUTCOMES.includes(receipt?.outcome) || receipt?.reason === 'execution_uncertain') return receipt
  const refuse = reason => controlLedger.refuse(command, reason)
  if (command.native || command.syncBoundary || !isDeepStrictEqual(command.ancestry.parent, command.issuer)) {
    return refuse('invalid_contract')
  }
  const initial = spawn.ownerFor(key.sessionId)
  if (!initial) return refuse('wrong_owner')
  if (!isDeepStrictEqual(initial.ancestry, command.ancestry) ||
      !isDeepStrictEqual(initial.target, { ...command.target, runId: null })) return refuse('workspace_denied')

  let text
  const answering = command.type === 'answer'
  if (answering) {
    const question = answerTarget(command, initial)
    if (!question || terminal(initial.aggregate.state)) return refuse('question_closed')
    if (question.secret) return refuse('workspace_denied')
  }
  if (command.type === 'follow_up') {
    const { execution, runId } = command.payload
    if (execution.kind !== 'turn' || !['run', 'plan'].includes(execution.mode)) return refuse('invalid_contract')
    if (identities.resolveEntity(runId)) return refuse('id_conflict')
  }
  if (answering || command.type === 'follow_up') {
    try {
      text = answering ? await readAnswer(command) : await input.read(command)
    } catch (error) {
      if (['content_invalid', 'invalid_contract', 'hash_mismatch'].includes(error.code)) return refuse('content_invalid')
      throw error
    }
  }

  // The same reentrant delivery lock serializes ordinary Stop and Queue.
  // An active daemon owns sessionLock throughout its turn.
  return withDeliveryLock(initial.localSessionId, () => {
    const mapping = spawn.ownerFor(key.sessionId)
    if (!mapping || mapping.localSessionId !== initial.localSessionId) return refuse('wrong_owner')
    const { aggregate, session, runId, localRunId } = mapping
    if (command.target.runId !== runId) return refuse(answering ? 'question_closed' : 'stale_state')
    if (command.type === 'status') {
      spawn.publishState(mapping)
      return controlLedger.status(key, mapping, spawn.ownerEvent)
    }
    const latest = store.listRuns(session.id, config.writeDir).at(-1)
    if (answering) {
      if (latest?.id !== localRunId || latest.endedAt || terminal(aggregate.state) || session.delegationDetached) {
        return refuse('question_closed')
      }
      return applyAnswer(command, key, mapping, text, refuse)
    }
    if (latest?.id !== localRunId || session.delegationDetached) return refuse('stale_state')
    if (command.type === 'stop' && (latest.endedAt || terminal(aggregate.state))) {
      spawn.publishState(mapping)
      return refuse('stale_state')
    }
    if (command.type === 'follow_up' && (!['agent', 'ask', 'plan'].includes(session.mode) ||
        command.payload.execution.mode !== (session.mode === 'plan' ? 'plan' : 'run'))) {
      return refuse('missing_capability')
    }
    if (command.type === 'stop') return deferStops(() => apply(command, key, mapping))
    return apply(command, key, mapping, text)
  })
}

const register = peers => {
  for (const type of ['stop', 'status', 'follow_up', 'answer']) peers.registerHandler('command:' + type, handle)
  peers.registerNativeReceipt('answer', answerReceipt)
  for (const type of ['stop', 'follow_up']) peers.registerNativeReceipt(type, nativeReceipt)
}

module.exports = { register, withDeliveryLock, terminal }
