const { OUTCOME_TRANSITIONS, TERMINAL_OUTCOMES, validateContract, contentDigest,
  commandKey, commandTimeOutcome, resultDeliveryKey } = require('../contracts')
const { demand, copy, same, keyOf, commandFloorKey, putOutbox, page, randomUUID } = require('./state')
const { receiptEvent, appendEvents, applyTransition } = require('./journal')
const { initializeOwnership, fenceEnvelope } = require('./fence')

const terminal = receipt => TERMINAL_OUTCOMES.includes(receipt.outcome)
const deliveryKeyOf = (state, command) => {
  const result = command.payload.result
  // Keep a previously committed v1.0 key when the session moves to v1.1.
  // Parent location changes never allocate a second logical continuation.
  const previous = Object.values(state.deliveries).find(item => item.resultId === result.resultId &&
    item.result.parent?.sessionId === result.parent?.sessionId && item.result.parent?.runId === result.parent?.runId)
  return previous?.key || resultDeliveryKey(result, command.protocol)
}
const makeReceipt = (command, outcome, reason, now) => validateContract('receipt', {
  protocol: command.protocol, commandId: command.id, commandSha256: contentDigest(command), issuerPeerId: command.issuer.peerId,
  target: command.target, owner: command.owner, outcome, reason, at: now, acceptedAt: now, updatedAt: now,
  effectRunId: null, resultId: command.payload.result?.resultId || null,
  nativeRequestId: command.native?.requestId || null, nativeRunId: command.native?.runId || null,
})
const changeReceipt = (state, entry, outcome, reason, now, extra = {}) => {
  const previous = entry.receipt
  now = Math.max(now, previous.updatedAt + 1)
  demand(!terminal(previous) && OUTCOME_TRANSITIONS[previous.outcome].includes(outcome), 'Invalid receipt transition', 'id_conflict')
  entry.receipt = validateContract('receipt', { ...previous, ...extra, outcome, reason, at: now, updatedAt: now })
  entry.acknowledgedBy = []
  if (terminal(entry.receipt)) entry.terminalAt = now
  receiptEvent(state, entry, now)
  return entry.receipt
}
const retainCancellation = (state, command, now) => {
  if (!['cancel', 'stop'].includes(command.type)) return null
  const intent = validateContract('cancellationIntent', { protocol: command.protocol, commandId: command.id,
    commandSha256: contentDigest(command), issuer: command.issuer, target: command.target, owner: command.owner,
    scope: command.type === 'stop' ? { kind: 'run', runId: command.payload.runId } : command.payload.scope,
    issuedAt: command.issuedAt, commandExpiresAt: command.expiresAt, recordedAt: now, acknowledgedAt: null })
  const key = commandKey(command)
  const previous = state.cancellations[key]
  demand(!previous || previous.intent.commandSha256 === intent.commandSha256, 'Cancellation identity conflict', 'id_conflict')
  return state.cancellations[key] ||= { intent, clearedBy: null }
}
const blockingCancellation = (state, command) => Object.values(state.cancellations).filter(({ intent, clearedBy }) => {
  if (clearedBy || intent.target.sessionId !== command.target.sessionId || ['stop', 'cancel', 'status'].includes(command.type)) return false
  const scope = intent.scope
  if (scope.kind === 'command') return scope.commandId === command.id
  if (scope.kind === 'run') return scope.runId === (command.payload.runId || command.target.runId)
  return scope.sessionId === command.target.sessionId
}).sort((a, b) => Number(a.intent.scope.kind === 'session') - Number(b.intent.scope.kind === 'session') ||
  b.intent.recordedAt - a.intent.recordedAt || b.intent.commandId.localeCompare(a.intent.commandId))[0]
const commandEntry = (state, issuerPeerId, commandId) => {
  validateContract('uuid', issuerPeerId)
  validateContract('uuid', commandId)
  const entry = state.commands[`${issuerPeerId}:${commandId}`]
  demand(entry, 'Command is unavailable or below its retained floor', 'replay_unavailable')
  return entry
}
const admissionFailure = (state, command) => {
  const aggregate = state.aggregates[keyOf(command)]
  const current = state.ownership[command.target.sessionId]
  if (current && current.current.peerId !== command.owner.peerId) return 'wrong_owner'
  if (current && current.current.epoch !== command.owner.epoch) return 'stale_epoch'
  if (aggregate && aggregate.target.workspaceId !== command.target.workspaceId) return 'workspace_denied'
  if (aggregate && !same(aggregate.ancestry, command.ancestry)) return 'id_conflict'
  if (command.type === 'spawn') return aggregate && aggregate.state !== 'absent' ? 'stale_state' : null
  if (!aggregate) return 'stale_state'
  if (command.expected.state !== null && aggregate.state !== command.expected.state) return 'stale_state'
  if (command.type !== 'deliver_result' && command.target.runId !== null && command.target.runId !== aggregate.runId) return 'stale_state'
  return null
}

const createCommands = ({ transaction, peerId, identities, writeDir, verifyNativeProof }) => {
  const submitCommand = ({ command, recipients, issuerFence }) => {
    validateContract('command', command)
    demand(command.issuer.peerId === peerId, 'Only the local issuer can submit commands', 'untrusted_peer')
    demand(Array.isArray(recipients) && recipients.length === 1 && recipients[0] === command.owner.peerId, 'Commands go directly to their owner')
    return transaction(state => {
      const key = commandKey(command)
      const existing = state.commands[key] || state.commandTombstones[key]
      if (existing) {
        demand(existing.receipt.commandSha256 === contentDigest(command), 'Command ID conflict', 'id_conflict')
        return existing.receipt
      }
      demand(command.issuedAt > (state.commandFloors[commandFloorKey(command)]?.issuedThrough ?? -1), 'Command is below retained floor', 'replay_unavailable')
      if (command.issuer.sessionId && state.ownership[command.issuer.sessionId]) {
        const issuer = state.ownership[command.issuer.sessionId]
        demand(issuerFence || issuer.current.epoch === 1, 'Transferred command issuer requires its current fence', 'stale_epoch')
        const expected = issuerFence || { peerId: command.issuer.peerId, epoch: 1 }
        fenceEnvelope(state, { target: { ...command.issuer }, owner: expected, protocol: command.protocol })
      }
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
    const existing = transaction(state => state.commands[commandKey(command)] || state.commandTombstones[commandKey(command)] || null)
    if (existing) {
      demand(existing.receipt.commandSha256 === contentDigest(command), 'Command ID conflict', 'id_conflict')
      demand(existing.direction === 'inbound', 'Local issuer loopback requires separate owner admission', 'id_conflict')
      return existing.receipt
    }
    return identities.withAuthorizedEffect(ticket.id, command, () =>
      transaction(state => admitCommand(state, command, ticket, clockOffsetMs)))
  }

  // Pulled commands enter under withVerifiedPull's identity lock. Both
  // transports use the same lifecycle transaction body and receipt ledger.
  const admitCommand = (state, command, ticket, clockOffsetMs) => {
    const key = commandKey(command)
    const duplicate = state.commands[key] || state.commandTombstones[key]
    if (duplicate) {
      demand(duplicate.receipt.commandSha256 === contentDigest(command), 'Command ID conflict', 'id_conflict')
      demand(duplicate.direction === 'inbound', 'Expected inbound command', 'id_conflict')
      return duplicate.receipt
    }
    demand(ticket.state !== 'finished', 'No receipt for finished authorization', 'id_conflict')
    demand(command.issuedAt > (state.commandFloors[commandFloorKey(command)]?.issuedThrough ?? -1), 'Command is below retained floor', 'replay_unavailable')
    initializeOwnership(state, state.aggregates[keyOf(command)] || command)
    fenceEnvelope(state, command)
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
      const deliveryKey = deliveryKeyOf(state, command)
      const delivery = state.deliveries[deliveryKey]
      if (delivery) {
        demand(delivery.resultSha256 === contentDigest(result) && delivery.continuationRunId === command.payload.continuationRunId,
          'Result or reserved continuation changed', 'id_conflict')
      } else state.deliveries[deliveryKey] = { key: deliveryKey, resultId: result.resultId, resultSha256: contentDigest(result),
        result: copy(result), continuationRunId: command.payload.continuationRunId, state: 'pending', effectKey: null, completedAt: null }
    }
    receiptEvent(state, entry, now)
    return entry.receipt
  }

  const acceptPulledCommand = (state, command, tickets, offset) => {
    const ticket = tickets.get(command)
    demand(ticket && command.target.peerId === peerId, 'Missing verified pull authorization', 'untrusted_peer')
    return admitCommand(state, command, ticket, offset)
  }

  const reserveEffect = ({ issuerPeerId, commandId, native, kind, contentReady = false }) => {
    const entry = transaction(state => commandEntry(state, issuerPeerId, commandId))
    demand(entry.direction === 'inbound', 'Only received commands have local effects')
    if (terminal(entry.receipt) || entry.effectIntent) return { receipt: entry.receipt, intent: entry.effectIntent, dispatch: false }
    return identities.withAuthorizedEffect(entry.ticketId, entry.command, () => transaction(state => {
      const current = commandEntry(state, issuerPeerId, commandId)
      if (terminal(current.receipt) || current.effectIntent) return { receipt: current.receipt, intent: current.effectIntent, dispatch: false }
      const command = current.command
      fenceEnvelope(state, command)
      const now = Date.now()
      const time = commandTimeOutcome(command, { now, clockOffsetMs: current.clockOffsetMs })
      const cancel = blockingCancellation(state, command)
      const acknowledges = cancel && ['resume', 'rekickoff'].includes(command.type) && cancel.intent.scope.kind === 'session' &&
        command.payload.acknowledgeCancellationId === cancel.intent.commandId
      const delivery = command.type === 'deliver_result' && state.deliveries[deliveryKeyOf(state, command)]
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
      const refs = require('../identity/access').commandRequest(command).refs
      demand(contentReady || refs.length === 0, 'Referenced content must be durably materialized', 'content_pending')
      demand(typeof kind === 'string' && kind.length > 0 && kind.length <= 128, 'Effect kind required')
      demand(native && Object.keys(native).every(key => ['protocol', 'requestId', 'sessionId', 'runId'].includes(key)), 'Invalid native reservation')
      validateContract('localId', native.requestId)
      validateContract('localId', native.sessionId)
      if (native.runId !== null) validateContract('localId', native.runId)
      if (native.protocol !== undefined) demand(native.protocol === 'native_spawn_v1', 'Invalid native reservation protocol')
      if (command.native) demand(native.requestId === command.native.requestId && native.sessionId === command.native.sessionId &&
        native.runId === command.native.runId, 'Native reservation changed', 'id_conflict')
      const key = commandKey(command)
      const logicalEffect = delivery ? delivery.key : key
      const reservationKeys = [`native:${native.sessionId}:${native.requestId}`]
      const newRunId = command.payload.runId || command.payload.continuationRunId
      if (newRunId && ['spawn', 'follow_up', 'resume', 'rekickoff', 'deliver_result'].includes(command.type)) {
        reservationKeys.push(`run:${command.target.sessionId}:${newRunId}`)
      }
      for (const reservationKey of reservationKeys) {
        demand(!state.reservations[reservationKey] || state.reservations[reservationKey] === logicalEffect,
          'Native request or run is already reserved by another logical effect', 'id_conflict')
      }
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
      for (const reservationKey of reservationKeys) state.reservations[reservationKey] = logicalEffect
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
      fenceEnvelope(state, command)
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
        const delivery = command.type === 'deliver_result' && state.deliveries[deliveryKeyOf(state, command)]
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
    fenceEnvelope(state, entry.command, entry)
    // Drivers supply durable native evidence, not transport ACKs. The native
    // receipt itself remains authoritative for whether launch/effect happened.
    demand(proof.nativeRequestId === intent.native.requestId && proof.nativeRunId === intent.native.runId &&
      typeof proof.reference === 'string' && proof.reference.length > 0, 'Native proof changed reservation', 'id_conflict')
    if (intent.native.protocol === 'native_spawn_v1' || entry.command.native) {
      const record = require('../../harness/spawnRecord').readReceipt({ version: 1,
        requestId: intent.native.requestId, sessionId: intent.native.sessionId }, writeDir)
      demand(record && record.reply && contentDigest(record) === proof.sha256 &&
        proof.reference === `native_spawn_v1:${intent.native.sessionId}:${intent.native.requestId}`, 'Native spawn receipt did not verify', 'execution_uncertain')
      demand(outcome === 'applied' ? record.reply.ok === true : record.reply.ok === false, 'Native spawn outcome conflicts with receipt', 'id_conflict')
    } else {
      // Controls and queued input keep their existing native receipt formats.
      // Their owning runtime card must verify those receipts before completion.
      demand(typeof verifyNativeProof === 'function' && verifyNativeProof(proof, copy(intent), copy(entry.command)) === true,
        'Native application receipt verifier is not configured or failed', 'execution_uncertain')
    }
    if (outcome === 'rejected') demand(proof.noEffect === true, 'Uncertain execution cannot be rejected', 'execution_uncertain')
    const now = Date.now()
    if (outcome === 'applied' && ['spawn', 'follow_up', 'resume', 'rekickoff', 'deliver_result'].includes(entry.command.type) && reason !== 'result_suppressed') {
      const runId = entry.command.payload.runId || entry.command.payload.continuationRunId
      demand(transition && (transition.patch?.runId === runId && transition.patch?.state && transition.patch.state !== 'absent' ||
        ['follow_up', 'deliver_result'].includes(entry.command.type) && proof.queued === true && transition.patch?.data !== undefined),
      'Execution completion must commit the new run or its verified native queue reservation')
    }
    if (transition) {
      demand(keyOf(transition) === keyOf(entry.command), 'Completion transition changed aggregate')
      applyTransition(state, { ...transition, protocol: entry.command.protocol }, entry)
    }
    demand(events.every(event => keyOf(event) === keyOf(entry.command)), 'Completion event changed aggregate')
    appendEvents(state, events, recipients, now, entry)
    intent.state = 'completed'
    intent.completedAt = now
    intent.proof = copy(proof)
    state.aggregates[keyOf(entry.command)].activeEffect = null
    if (outcome === 'applied' && intent.acknowledgeCancellationId) {
      for (const cancellation of Object.values(state.cancellations)) {
        if (cancellation.intent.target.sessionId === entry.command.target.sessionId && cancellation.intent.scope.kind === 'session' &&
          cancellation.intent.recordedAt <= intent.reservedAt && !cancellation.clearedBy) {
          cancellation.clearedBy = entry.command.id
        }
      }
    }
    if (entry.command.type === 'deliver_result') {
      const delivery = state.deliveries[deliveryKeyOf(state, entry.command)]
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
    fenceEnvelope(state, entry.command, entry)
    if (entry.receipt.outcome !== 'pending') changeReceipt(state, entry, 'pending', 'execution_uncertain', Date.now())
    return { receipt: entry.receipt, intent: entry.effectIntent }
  })
  const applyStatus = ({ issuerPeerId, commandId }) => {
    const entry = transaction(state => commandEntry(state, issuerPeerId, commandId))
    demand(entry.direction === 'inbound' && entry.command.type === 'status', 'Status command required')
    if (terminal(entry.receipt)) return { receipt: entry.receipt, snapshot: entry.statusSnapshot || null }
    return identities.withAuthorizedEffect(entry.ticketId, entry.command, () => transaction(state => {
      const current = commandEntry(state, issuerPeerId, commandId)
      if (terminal(current.receipt)) return { receipt: current.receipt, snapshot: current.statusSnapshot || null }
      fenceEnvelope(state, current.command)
      const now = Date.now()
      const time = commandTimeOutcome(current.command, { now, clockOffsetMs: current.clockOffsetMs })
      const failure = admissionFailure(state, current.command)
      if (time || failure) changeReceipt(state, current, time?.outcome || 'rejected', time?.reason || failure, now)
      else {
        current.statusSnapshot = copy(state.aggregates[keyOf(current.command)])
        changeReceipt(state, current, 'applied', 'none', now)
      }
      return { receipt: current.receipt, snapshot: current.statusSnapshot || null }
    }))
  }
  const getReceipt = ({ issuerPeerId, commandId }) => transaction(state =>
    state.commands[`${issuerPeerId}:${commandId}`]?.receipt || state.commandTombstones[`${issuerPeerId}:${commandId}`]?.receipt || null)
  const listCommands = options => transaction(state => page(Object.values(state.commands), options))
  const listRecoverableEffects = options => transaction(state => page(Object.values(state.commands)
    .filter(entry => entry.effectIntent && !terminal(entry.receipt)), options))
  const listCancellations = options => transaction(state => page(Object.values(state.cancellations), options))
  const acknowledgeReceipt = ({ issuerPeerId, commandId, recipient, receipt }) => transaction(state => {
    const entry = commandEntry(state, issuerPeerId, commandId)
    demand(entry.recipients.includes(recipient), 'Unknown receipt recipient')
    demand(same(entry.receipt, receipt), 'Receipt acknowledgement is stale', 'stale_state')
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
        const ownership = state.ownership[entry.command.target.sessionId]
        // Historical receipts stay frozen. The successor reconciles its own
        // effects, never writes an old owner's command_outcome stream.
        if (ownership && (ownership.phase === 'released' || ownership.current.peerId !== entry.command.owner.peerId ||
          ownership.current.epoch !== entry.command.owner.epoch || ownership.phase === 'quiescing' && !entry.effectIntent)) continue
        fenceEnvelope(state, entry.command, entry.effectIntent ? entry : null)
        if (entry.effectIntent?.state === 'dispatching') {
          entry.effectIntent.invalidation = copy(invalidation)
        } else {
          if (entry.effectIntent) {
            entry.effectIntent.state = 'cancelled'
            entry.effectIntent.invalidation = copy(invalidation)
            const aggregate = state.aggregates[keyOf(entry.command)]
            if (aggregate?.activeEffect === commandKey(entry.command)) aggregate.activeEffect = null
            if (entry.command.type === 'deliver_result') state.deliveries[deliveryKeyOf(state, entry.command)].effectKey = null
          }
          changeReceipt(state, entry, 'rejected', 'workspace_denied', Date.now())
        }
        affected.push({ receipt: entry.receipt, intent: entry.effectIntent })
      }
      return affected
    })
  }
  // The lifecycle commit precedes finishing the identity ticket. A crash in
  // between is repairable and never revives the effect. Keep this lock order:
  // identity -> lifecycle for effects, never identity inside a lifecycle lock.
  const finishAuthorization = receipt => {
    if (!receipt || !terminal(receipt)) return
    const entry = transaction(state => state.commands[`${receipt.issuerPeerId}:${receipt.commandId}`] || null)
    if (!entry?.ticketId || entry.authorizationFinishedAt) return
    identities.finishAuthorization({ ticketId: entry.ticketId,
      outcome: receipt.outcome === 'applied' ? 'applied' : receipt.outcome === 'cancelled' ? 'cancelled' : 'failed' })
    transaction(state => {
      const current = state.commands[`${receipt.issuerPeerId}:${receipt.commandId}`]
      if (current) current.authorizationFinishedAt = Date.now()
    })
  }
  const settle = operation => args => {
    const result = operation(args)
    finishAuthorization(result.receipt || result)
    return result
  }
  const reconcileAuthorizations = () => {
    const receipts = transaction(state => Object.values(state.commands).filter(entry => entry.ticketId &&
      !entry.authorizationFinishedAt && terminal(entry.receipt)).map(entry => entry.receipt))
    receipts.forEach(finishAuthorization)
    return { finished: receipts.length }
  }
  return { submitCommand, acceptCommand: settle(acceptCommand), acceptPulledCommand, reserveEffect: settle(reserveEffect),
    dispatchEffect, completeEffect: settle(completeEffect), markUncertain, applyStatus: settle(applyStatus), reconcileAuthorizations,
    getReceipt, listCommands, listRecoverableEffects, listCancellations, acknowledgeReceipt, reconcileInvalidations }
}

module.exports = { createCommands, terminal, changeReceipt, commandEntry, retainCancellation, blockingCancellation }
