const { PROTOCOL, OUTCOME_TRANSITIONS, TERMINAL_OUTCOMES, validateContract, contentDigest,
  commandKey, commandTimeOutcome, resultDeliveryKey } = require('../contracts')
const { demand, copy, same, keyOf, commandFloorKey, putOutbox, page, randomUUID } = require('./state')
const { receiptEvent, appendEvents, applyTransition } = require('./journal')

const terminal = receipt => TERMINAL_OUTCOMES.includes(receipt.outcome)
const makeReceipt = (command, outcome, reason, now) => validateContract('receipt', {
  protocol: PROTOCOL, commandId: command.id, commandSha256: contentDigest(command), issuerPeerId: command.issuer.peerId,
  target: command.target, owner: command.owner, outcome, reason, at: now, acceptedAt: now, updatedAt: now,
  effectRunId: null, resultId: command.payload.result?.resultId || null,
  nativeRequestId: command.native?.requestId || null, nativeRunId: command.native?.runId || null,
})
const changeReceipt = (state, entry, outcome, reason, now, extra = {}) => {
  const previous = entry.receipt
  demand(!terminal(previous) && OUTCOME_TRANSITIONS[previous.outcome].includes(outcome), 'Invalid receipt transition', 'id_conflict')
  entry.receipt = validateContract('receipt', { ...previous, ...extra, outcome, reason, at: now, updatedAt: now })
  if (terminal(entry.receipt)) entry.terminalAt = now
  receiptEvent(state, entry, now)
  return entry.receipt
}
const retainCancellation = (state, command, now) => {
  if (!['cancel', 'stop'].includes(command.type)) return null
  const intent = validateContract('cancellationIntent', { protocol: PROTOCOL, commandId: command.id,
    commandSha256: contentDigest(command), issuer: command.issuer, target: command.target, owner: command.owner,
    scope: command.type === 'stop' ? { kind: 'run', runId: command.payload.runId } : command.payload.scope,
    issuedAt: command.issuedAt, commandExpiresAt: command.expiresAt, recordedAt: now, acknowledgedAt: null })
  const key = commandKey(command)
  const previous = state.cancellations[key]
  demand(!previous || previous.intent.commandSha256 === intent.commandSha256, 'Cancellation identity conflict', 'id_conflict')
  return state.cancellations[key] ||= { intent, clearedBy: null }
}
const blockingCancellation = (state, command) => Object.values(state.cancellations).find(({ intent, clearedBy }) => {
  if (clearedBy || keyOf(intent) !== keyOf(command) || ['stop', 'cancel', 'status'].includes(command.type)) return false
  const scope = intent.scope
  if (scope.kind === 'command') return scope.commandId === command.id
  if (scope.kind === 'run') return scope.runId === (command.payload.runId || command.target.runId)
  return scope.sessionId === command.target.sessionId
})
const commandEntry = (state, issuerPeerId, commandId) => {
  validateContract('uuid', issuerPeerId)
  validateContract('uuid', commandId)
  const entry = state.commands[`${issuerPeerId}:${commandId}`]
  demand(entry, 'Command is unavailable or below its retained floor', 'replay_unavailable')
  return entry
}
const admissionFailure = (state, command) => {
  const aggregate = state.aggregates[keyOf(command)]
  const other = Object.values(state.aggregates).find(item => item.target.sessionId === command.target.sessionId)
  if (other && other.owner.peerId !== command.owner.peerId) return 'wrong_owner'
  if (other && other.owner.epoch !== command.owner.epoch) return 'stale_epoch'
  if (command.type === 'spawn') return aggregate && aggregate.state !== 'absent' ? 'stale_state' : null
  if (!aggregate) return 'stale_state'
  if (command.expected.state !== null && aggregate.state !== command.expected.state) return 'stale_state'
  if (command.type !== 'deliver_result' && command.target.runId !== null && command.target.runId !== aggregate.runId) return 'stale_state'
  return null
}

const createCommands = ({ transaction, peerId, identities }) => {
  const submitCommand = ({ command, recipients }) => {
    validateContract('command', command)
    demand(command.issuer.peerId === peerId, 'Only the local issuer can submit commands', 'untrusted_peer')
    demand(Array.isArray(recipients) && recipients.length === 1 && recipients[0] === command.owner.peerId, 'Commands go directly to their owner')
    return transaction(state => {
      const key = commandKey(command)
      const existing = state.commands[key]
      if (existing) {
        demand(existing.receipt.commandSha256 === contentDigest(command), 'Command ID conflict', 'id_conflict')
        return existing.receipt
      }
      demand(command.issuedAt > (state.commandFloors[commandFloorKey(command)]?.issuedThrough ?? -1), 'Command is below retained floor', 'replay_unavailable')
      const now = Date.now()
      retainCancellation(state, command, now)
      const entry = { command: copy(command), direction: 'outbound', receipt: makeReceipt(command, 'accepted', 'none', now),
        recipients: [...recipients], acknowledgedBy: [], ticketId: null, effectIntent: null, terminalAt: null }
      state.commands[key] = entry
      putOutbox(state, command, recipients, now)
      return entry.receipt
    })
  }

  const acceptCommand = ({ auth, command, clockOffsetMs }) => {
    validateContract('command', command)
    demand(command.target.peerId === peerId, 'Command targets another owner', 'wrong_owner')
    const ticket = identities.authorizeCommand(auth, command)
    // Authenticate even duplicates. Finished tickets may only read receipts.
    const existing = transaction(state => state.commands[commandKey(command)] || null)
    if (existing) {
      demand(existing.receipt.commandSha256 === contentDigest(command), 'Command ID conflict', 'id_conflict')
      demand(existing.direction === 'inbound', 'Local issuer loopback requires separate owner admission', 'id_conflict')
      return existing.receipt
    }
    return identities.withAuthorizedEffect(ticket.id, command, () => transaction(state => {
      const key = commandKey(command)
      const duplicate = state.commands[key]
      if (duplicate) {
        demand(duplicate.receipt.commandSha256 === contentDigest(command), 'Command ID conflict', 'id_conflict')
        return duplicate.receipt
      }
      demand(command.issuedAt > (state.commandFloors[commandFloorKey(command)]?.issuedThrough ?? -1), 'Command is below retained floor', 'replay_unavailable')
      const now = Date.now()
      // Cancellation survives even when its delivery command has expired.
      retainCancellation(state, command, now)
      const time = commandTimeOutcome(command, { now, clockOffsetMs })
      const entry = { command: copy(command), direction: 'inbound', receipt: makeReceipt(command, time?.outcome || 'pending', time?.reason || 'none', now),
        recipients: [command.issuer.peerId], acknowledgedBy: [], ticketId: ticket.id, clockOffsetMs,
        effectIntent: null, terminalAt: time ? now : null }
      state.commands[key] = entry
      if (command.type === 'deliver_result') {
        const result = command.payload.result
        const deliveryKey = resultDeliveryKey(result)
        const delivery = state.deliveries[deliveryKey]
        if (delivery) {
          demand(delivery.resultSha256 === contentDigest(result) && delivery.continuationRunId === command.payload.continuationRunId,
            'Result or reserved continuation changed', 'id_conflict')
        } else state.deliveries[deliveryKey] = { key: deliveryKey, resultId: result.resultId, resultSha256: contentDigest(result),
          result: copy(result), continuationRunId: command.payload.continuationRunId, state: 'pending', effectKey: null, completedAt: null }
      }
      receiptEvent(state, entry, now)
      return entry.receipt
    }))
  }

  const reserveEffect = ({ issuerPeerId, commandId, native, kind, contentReady = false }) => {
    const entry = transaction(state => commandEntry(state, issuerPeerId, commandId))
    demand(entry.direction === 'inbound', 'Only received commands have local effects')
    if (terminal(entry.receipt) || entry.effectIntent) return { receipt: entry.receipt, intent: entry.effectIntent, dispatch: false }
    return identities.withAuthorizedEffect(entry.ticketId, entry.command, () => transaction(state => {
      const current = commandEntry(state, issuerPeerId, commandId)
      if (terminal(current.receipt) || current.effectIntent) return { receipt: current.receipt, intent: current.effectIntent, dispatch: false }
      const command = current.command
      const now = Date.now()
      const time = commandTimeOutcome(command, { now, clockOffsetMs: current.clockOffsetMs })
      const cancel = blockingCancellation(state, command)
      const acknowledges = cancel && ['resume', 'rekickoff'].includes(command.type) && cancel.intent.scope.kind === 'session' &&
        command.payload.acknowledgeCancellationId === cancel.intent.commandId
      const delivery = command.type === 'deliver_result' && state.deliveries[resultDeliveryKey(command.payload.result)]
      if (delivery && ['delivered', 'suppressed'].includes(delivery.state)) {
        changeReceipt(state, current, 'applied', delivery.state === 'suppressed' ? 'result_suppressed' : 'none', now,
          { effectRunId: delivery.state === 'delivered' ? delivery.continuationRunId : null })
        return { receipt: current.receipt, intent: null, dispatch: false }
      }
      if (time || cancel && !acknowledges && !delivery) {
        changeReceipt(state, current, time?.outcome || 'cancelled', time?.reason || 'cancel_intent', now)
        return { receipt: current.receipt, intent: null, dispatch: false }
      }
      if (delivery && (cancel || command.payload.result.dontReturn)) {
        delivery.state = 'suppressed'
        delivery.completedAt = now
        changeReceipt(state, current, 'applied', 'result_suppressed', now)
        return { receipt: current.receipt, intent: null, dispatch: false }
      }
      const failure = admissionFailure(state, command)
      if (failure) {
        changeReceipt(state, current, 'rejected', failure, now)
        return { receipt: current.receipt, intent: null, dispatch: false }
      }
      const refs = require('../identity/access').commandReferences(command)
      demand(contentReady || refs.length === 0, 'Referenced content must be durably materialized', 'content_pending')
      demand(typeof kind === 'string' && kind.length > 0 && kind.length <= 128, 'Effect kind required')
      validateContract('nativeSpawn', native)
      if (command.native) demand(same(native, command.native), 'Native reservation changed', 'id_conflict')
      const key = commandKey(command)
      let aggregate = state.aggregates[keyOf(command)]
      if (!aggregate) {
        aggregate = state.aggregates[keyOf(command)] = { target: copy(command.target), owner: copy(command.owner), ancestry: copy(command.ancestry),
          localSessionId: native.sessionId, state: 'absent', runId: null, data: null, revision: 0, activeEffect: null }
      }
      demand(!aggregate.activeEffect || aggregate.activeEffect === key, 'Another effect is reserved', 'owner_busy')
      if (delivery) demand(!delivery.effectKey || delivery.effectKey === key, 'Result continuation already reserved', 'parent_busy')
      const intent = { id: randomUUID(), key, kind, native: copy(native), state: 'reserved', reservedAt: now,
        dispatchedAt: null, completedAt: null, invalidation: null, acknowledgeCancellationId: acknowledges ? cancel.intent.commandId : null }
      current.effectIntent = intent
      aggregate.activeEffect = key
      if (delivery) delivery.effectKey = key
      changeReceipt(state, current, 'executing', 'none', now, { nativeRequestId: native.requestId, nativeRunId: native.runId,
        effectRunId: command.payload.runId || command.payload.continuationRunId || command.target.runId })
      return { receipt: current.receipt, intent, dispatch: false }
    }))
  }

  // The callback must synchronously use the reserved native request/run IDs.
  // It may return a promise only through its own durable native queue, never
  // directly. A crash/throw after checkpoint requires native receipt recovery.
  const dispatchEffect = ({ issuerPeerId, commandId }, dispatch) => {
    demand(typeof dispatch === 'function' && dispatch.constructor.name !== 'AsyncFunction', 'A synchronous native dispatcher is required')
    const entry = transaction(state => commandEntry(state, issuerPeerId, commandId))
    demand(entry.effectIntent, 'Reserve a native effect before dispatch')
    if (entry.effectIntent.state !== 'reserved' || terminal(entry.receipt)) return { receipt: entry.receipt, intent: entry.effectIntent, dispatched: false }
    return identities.withAuthorizedEffect(entry.ticketId, entry.command, authorization => transaction((state, checkpoint) => {
      const current = commandEntry(state, issuerPeerId, commandId)
      const intent = current.effectIntent
      if (intent.state !== 'reserved' || terminal(current.receipt)) return { receipt: current.receipt, intent, dispatched: false }
      const now = Date.now()
      const command = current.command
      const aggregate = state.aggregates[keyOf(command)]
      demand(aggregate?.activeEffect === commandKey(command), 'Effect reservation was fenced', 'stale_epoch')
      const cancel = blockingCancellation(state, command)
      const failure = admissionFailure(state, command)
      const time = commandTimeOutcome(command, { now, clockOffsetMs: current.clockOffsetMs })
      if (time || failure || cancel && cancel.intent.commandId !== intent.acknowledgeCancellationId) {
        // No dispatch happened. executing -> rejected/cancelled is safe here.
        intent.state = 'cancelled'
        intent.completedAt = now
        aggregate.activeEffect = null
        changeReceipt(state, current, cancel ? 'cancelled' : 'rejected', cancel ? 'cancel_intent' : failure || time.reason, now)
        const delivery = command.type === 'deliver_result' && state.deliveries[resultDeliveryKey(command.payload.result)]
        if (delivery) delivery.effectKey = null
        return { receipt: current.receipt, intent, dispatched: false }
      }
      intent.state = 'dispatching'
      intent.dispatchedAt = now
      checkpoint()
      const result = dispatch({ intent: copy(intent), command: copy(command), authorization })
      demand(!result?.then, 'Native dispatch must return synchronously')
      return { receipt: current.receipt, intent, dispatched: true, result }
    }))
  }

  const completeEffect = ({ issuerPeerId, commandId, outcome, reason = 'none', proof, transition = null, events = [], recipients = [] }) => transaction(state => {
    const entry = commandEntry(state, issuerPeerId, commandId)
    const intent = entry.effectIntent
    demand(intent, 'No effect intent to complete')
    demand(['applied', 'cancelled', 'rejected'].includes(outcome), 'Invalid completion outcome')
    demand(proof && typeof proof === 'object', 'Durable native receipt evidence is required')
    if (terminal(entry.receipt)) {
      demand(entry.receipt.outcome === outcome && same(intent.proof, proof), 'Terminal receipt cannot change', 'id_conflict')
      return entry.receipt
    }
    // Drivers supply durable native evidence, not transport ACKs. The native
    // receipt itself remains authoritative for whether launch/effect happened.
    demand(proof.nativeRequestId === intent.native.requestId && proof.nativeRunId === intent.native.runId &&
      typeof proof.reference === 'string' && proof.reference.length > 0, 'Native proof changed reservation', 'id_conflict')
    if (outcome === 'rejected') demand(proof.noEffect === true, 'Uncertain execution cannot be rejected', 'execution_uncertain')
    const now = Date.now()
    if (transition) {
      demand(keyOf(transition) === keyOf(entry.command), 'Completion transition changed aggregate')
      applyTransition(state, transition)
    }
    demand(events.every(event => keyOf(event) === keyOf(entry.command)), 'Completion event changed aggregate')
    appendEvents(state, events, recipients, now)
    intent.state = 'completed'
    intent.completedAt = now
    intent.proof = copy(proof)
    state.aggregates[keyOf(entry.command)].activeEffect = null
    if (outcome === 'applied' && intent.acknowledgeCancellationId) {
      for (const cancellation of Object.values(state.cancellations)) {
        if (keyOf(cancellation.intent) === keyOf(entry.command) && cancellation.intent.commandId === intent.acknowledgeCancellationId) {
          cancellation.clearedBy = entry.command.id
        }
      }
    }
    if (entry.command.type === 'deliver_result') {
      const delivery = state.deliveries[resultDeliveryKey(entry.command.payload.result)]
      if (outcome === 'applied') {
        delivery.state = reason === 'result_suppressed' ? 'suppressed' : 'delivered'
        delivery.completedAt = now
      } else if (proof.noEffect === true) delivery.effectKey = null
    }
    return changeReceipt(state, entry, outcome, reason, now)
  })

  const markUncertain = ({ issuerPeerId, commandId }) => transaction(state => {
    const entry = commandEntry(state, issuerPeerId, commandId)
    demand(entry.effectIntent?.state === 'dispatching', 'Only a dispatched effect can be uncertain')
    if (entry.receipt.outcome !== 'pending') changeReceipt(state, entry, 'pending', 'execution_uncertain', Date.now())
    return { receipt: entry.receipt, intent: entry.effectIntent }
  })
  const getReceipt = ({ issuerPeerId, commandId }) => transaction(state => state.commands[`${issuerPeerId}:${commandId}`]?.receipt || null)
  const listCommands = options => transaction(state => page(Object.values(state.commands), options))
  const listRecoverableEffects = options => transaction(state => page(Object.values(state.commands)
    .filter(entry => entry.effectIntent && !terminal(entry.receipt)), options))
  const listCancellations = options => transaction(state => page(Object.values(state.cancellations), options))
  const acknowledgeReceipt = ({ issuerPeerId, commandId, recipient }) => transaction(state => {
    const entry = commandEntry(state, issuerPeerId, commandId)
    demand(entry.recipients.includes(recipient), 'Unknown receipt recipient')
    if (!entry.acknowledgedBy.includes(recipient)) entry.acknowledgedBy.push(recipient)
    return entry.receipt
  })
  const reconcileInvalidations = () => {
    const invalidations = []
    let after = 0
    do {
      const result = identities.listInvalidatedWork({ after, limit: 500 })
      invalidations.push(...result.items)
      after = result.next
    } while (after !== null)
    return transaction(state => {
      const affected = []
      for (const entry of Object.values(state.commands)) {
        const invalidation = invalidations.find(item => item.id === entry.ticketId)
        if (!invalidation || terminal(entry.receipt)) continue
        if (entry.effectIntent?.state === 'dispatching') {
          entry.effectIntent.invalidation = copy(invalidation)
        } else {
          if (entry.effectIntent) {
            entry.effectIntent.state = 'cancelled'
            entry.effectIntent.invalidation = copy(invalidation)
            const aggregate = state.aggregates[keyOf(entry.command)]
            if (aggregate?.activeEffect === commandKey(entry.command)) aggregate.activeEffect = null
            if (entry.command.type === 'deliver_result') state.deliveries[resultDeliveryKey(entry.command.payload.result)].effectKey = null
          }
          changeReceipt(state, entry, 'rejected', 'workspace_denied', Date.now())
        }
        affected.push({ receipt: entry.receipt, intent: entry.effectIntent })
      }
      return affected
    })
  }
  return { submitCommand, acceptCommand, reserveEffect, dispatchEffect, completeEffect, markUncertain,
    getReceipt, listCommands, listRecoverableEffects, listCancellations, acknowledgeReceipt, reconcileInvalidations }
}

module.exports = { createCommands, terminal, changeReceipt, commandEntry, retainCancellation }
