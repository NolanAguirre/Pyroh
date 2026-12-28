const { randomUUID } = require('node:crypto')
const { commandTimeOutcome, validateContract } = require('../contracts')
const { createStorageState, same, keyOf, demand } = require('../storage/state')
const { createCommands, changeReceipt, commandEntry, blockingCancellation, terminal } = require('../storage/commands')
const { createJournal } = require('../storage/journal')
const { fenceEnvelope } = require('../storage/fence')

// Use the same lifecycle file, lock, admission rules and outbox as the peer
// inbox. Never acquire identity inside a lifecycle transaction.
const createSpawnLedger = ({ peerId, identities, writeDir }) => {
  const context = createStorageState({ peerId, writeDir })
  const { transaction, fencedTransaction } = context
  const { commitTransition } = createJournal(context)

  const inbound = (state, command) => {
    const entry = commandEntry(state, command.issuer.peerId, command.id)
    demand(entry.direction === 'inbound' && command.type === 'spawn' && same(entry.command, command),
      'Different spawn command', 'id_conflict')
    fenceEnvelope(state, command)
    return entry
  }

  const pending = command => transaction(state => {
    const entry = inbound(state, command)
    if (terminal(entry.receipt) || entry.effectIntent?.state === 'dispatching') return null
    return { ticketId: entry.ticketId, native: entry.effectIntent?.native }
  })

  // Owner admission starts pending. Announce acceptance without regressing
  // the receipt to issuer-side "accepted". Commit it together with the
  // executing receipt so no reader can pair it with the old pending receipt.
  const accept = (command, native) => transaction(state => {
    const entry = inbound(state, command)
    if (entry.effectIntent || terminal(entry.receipt) || blockingCancellation(state, command) ||
        commandTimeOutcome(command, { now: Date.now(), clockOffsetMs: entry.clockOffsetMs })) return
    const { target, owner, ancestry, protocol, correlationId } = command
    const key = keyOf(command)
    if (state.aggregates[key]) return
    state.aggregates[key] = { target, owner, ancestry, localSessionId: native.sessionId,
      state: 'absent', runId: null, data: null, revision: 0, activeEffect: null }
    const { peerId, workspaceId, sessionId } = target
    const event = { protocol, kind: 'event', type: 'command_outcome', id: randomUUID(),
      correlationId, causationId: command.id, target, owner, ancestry, native: null, syncBoundary: null,
      issuer: { peerId, workspaceId, sessionId, runId: null }, occurredAt: Date.now(),
      payload: { commandId: command.id, outcome: 'accepted', reason: 'none', at: entry.receipt.acceptedAt,
        effectRunId: null, resultId: null } }
    commitTransition({ target, owner, protocol, expectedRevision: 0, patch: {},
      events: [event], recipients: [command.issuer.peerId] })
  })

  const reserve = request => {
    // Join only storage work inside reserveEffect's existing authorization.
    const withAuthorizedEffect = (ticketId, command, commit) =>
      identities.withAuthorizedEffect(ticketId, command, authorization =>
        fencedTransaction(state => fenceEnvelope(state, command), () => {
          accept(command, request.native)
          return commit(authorization)
        }))
    return createCommands({ ...context, identities: { ...identities, withAuthorizedEffect } }).reserveEffect(request)
  }

  // Preflight failures have no native effect to prove. Retain expiry and
  // cancellation precedence, even if either arrived during the content read.
  const reject = (command, reason) => transaction(state => {
    const entry = inbound(state, command)
    if (terminal(entry.receipt) || entry.effectIntent?.state === 'dispatching') return entry.receipt
    const now = Date.now()
    const time = commandTimeOutcome(command, { now, clockOffsetMs: entry.clockOffsetMs })
    const cancelled = blockingCancellation(state, command)
    if (entry.effectIntent) {
      const aggregate = state.aggregates[keyOf(command)]
      demand(entry.effectIntent.state === 'reserved' && aggregate.activeEffect === entry.effectIntent.key,
        'Unexpected spawn reservation', 'id_conflict')
      entry.effectIntent.state = 'cancelled'
      entry.effectIntent.completedAt = now
      aggregate.activeEffect = null
    }
    const outcome = cancelled ? 'cancelled' : time && !entry.effectIntent ? time.outcome : 'rejected'
    return changeReceipt(state, entry, outcome, cancelled ? 'cancel_intent' : time?.reason || reason, now)
  })

  // createSession allocates the physical id. Only the dispatch that still
  // owns the absent aggregate can resolve its provisional local address.
  // Preserve the original intent and reservation keys for proof and replay.
  const linkSession = (command, intent, localSessionId) => transaction(state => {
    validateContract('localId', localSessionId)
    const entry = inbound(state, command)
    const aggregate = state.aggregates[keyOf(command)]
    demand(entry.effectIntent?.id === intent.id && entry.effectIntent.state === 'dispatching' &&
      aggregate.activeEffect === intent.key && aggregate.state === 'absent' &&
      aggregate.localSessionId === intent.native.sessionId && !state.ownershipBindings[command.target.sessionId],
    'Spawn reservation changed', 'id_conflict')
    aggregate.localSessionId = localSessionId
    return aggregate.revision
  })

  // Avoid reopening native sessions and identity records for finished runs.
  // Only use this snapshot to select candidates. The watcher reads current
  // bindings and commits against the aggregate revision before publishing.
  const watchable = () => transaction(state => Object.values(state.aggregates)
    .filter(item => item.owner.peerId === peerId && !item.activeEffect && item.runId &&
      ['executing', 'waiting', 'queued'].includes(item.state))
    .map(item => item.target.sessionId))

  return { pending, reserve, reject, linkSession, watchable }
}

module.exports = { createSpawnLedger }
