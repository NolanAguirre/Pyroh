const { commandKey, commandTimeOutcome, contentDigest, validateContract } = require('../contracts')
const { checkHello, createHello, validateDelivery } = require('../peers/protocol')
const { eventCommand } = require('../storage/peerJournal')
const { createStorageState, demand, keyOf, same } = require('../storage/state')
const { createCommands, changeReceipt, commandEntry, terminal, blockingCancellation } = require('../storage/commands')
const { fenceEnvelope } = require('../storage/fence')
const { appendEvents } = require('../storage/journal')

const createControlLedger = ({ peerId, identities, writeDir }) => {
  const context = createStorageState({ peerId, writeDir })
  const { transaction, fencedTransaction } = context

  // Read one consistent projection. Transport ACKs do not settle commands.
  const snapshot = remote => transaction(state => {
    const entry = state.commands[peerId + ':' + remote.commandId]
    if (!entry) return null
    const spawn = entry.command
    demand(entry.direction === 'outbound' && spawn.type === 'spawn' && spawn.owner.peerId === remote.peerId &&
      spawn.owner.epoch === 1, 'Shadow assignment changed', 'wrong_owner')
    const key = keyOf(spawn)
    const aggregate = state.aggregates[key]
    const pending = []
    for (const item of Object.values(state.commands)) {
      if (item.direction !== 'outbound' || terminal(item.receipt) || keyOf(item.command) !== key) continue
      pending.push({ type: item.command.type, runId: item.command.target.runId,
        ...(item.command.type === 'answer' && { questionId: item.command.payload.questionId }),
        expiresAt: item.command.expiresAt, receipt: item.receipt })
    }
    let latest
    for (const { event, appliedAt } of Object.values(state.inbox)) {
      if (!appliedAt || event.type !== 'session_state' || keyOf(event) !== key) continue
      if (!latest || BigInt(event.sequence) > BigInt(latest.sequence)) latest = event
    }
    return { spawn, pending, freshAt: latest?.occurredAt ?? null,
      runId: aggregate?.runId || spawn.payload.runId,
      state: aggregate?.runId ? aggregate.state : remote.state, outcome: entry.receipt.outcome }
  })

  // Only settle a pre-dispatch refusal. The authenticated peer inbox already
  // committed the run cancellation alongside stop, even for an absent session.
  const refuse = (command, reason) => transaction(state => {
    const entry = commandEntry(state, command.issuer.peerId, command.id)
    demand(entry.direction === 'inbound' && same(entry.command, command), 'Control binding changed', 'id_conflict')
    if (terminal(entry.receipt) || entry.effectIntent?.state === 'dispatching') return entry.receipt
    fenceEnvelope(state, command)
    const aggregate = state.aggregates[keyOf(command)]
    const now = Date.now()
    if (entry.effectIntent) {
      demand(entry.effectIntent.state === 'reserved' && aggregate?.activeEffect === commandKey(command),
        'Control reservation changed', 'id_conflict')
      aggregate.activeEffect = null
      entry.effectIntent.state = 'cancelled'
      entry.effectIntent.completedAt = now
    }
    const time = commandTimeOutcome(command, { now, clockOffsetMs: entry.clockOffsetMs })
    if (time && !entry.effectIntent) return changeReceipt(state, entry, time.outcome, time.reason, now)
    if (blockingCancellation(state, command)) return changeReceipt(state, entry, 'cancelled', 'cancel_intent', now)
    if (command.type === 'stop' && !aggregate?.runId) {
      const intent = state.cancellations[commandKey(command)]?.intent
      const spawn = Object.values(state.commands).find(item => item.command.type === 'spawn' &&
        item.direction === 'inbound' && keyOf(item.command) === keyOf(command) &&
        item.command.payload.runId === command.target.runId && same(item.command.issuer, command.issuer))
      if (intent?.scope.runId === command.target.runId && spawn?.receipt.outcome === 'cancelled') {
        return changeReceipt(state, entry, 'cancelled', 'cancel_intent', now)
      }
    }
    return changeReceipt(state, entry, 'rejected', time?.reason || reason, now)
  })

  // applyOnce is restricted to native mutations. Join the dedicated status
  // receipt and its fresh event in the same authorized lifecycle commit.
  const status = (key, mapping, ownerEvent) => {
    const withAuthorizedEffect = (id, command, commit) =>
      identities.withAuthorizedEffect(id, command, authorization =>
        fencedTransaction(state => fenceEnvelope(state, command), () => {
          const result = commit(authorization)
          if (result.receipt.outcome === 'applied') {
            const { state, runId } = result.snapshot
            const event = ownerEvent({ ...mapping, runId }, 'session_state', { state, runId },
              { causationId: command.id })
            transaction(ledger => appendEvents(ledger, [event], [command.issuer.peerId], Date.now()))
          }
          return result
        }))
    const commands = createCommands({ ...context, identities: { ...identities, withAuthorizedEffect } })
    return commands.applyStatus(key).receipt
  }

  const queuedSessions = () => transaction(state => Object.values(state.aggregates)
    .filter(item => item.owner.peerId === peerId && !item.activeEffect && item.data?.followUps?.length)
    // recordResult fences against the current run. Keep it current across
    // failed exports and restarts until its completion reaches the outbox.
    .filter(item => Object.values(state.results).some(({ result }) =>
      result.child.sessionId === item.target.sessionId && result.child.runId === item.runId))
    .map(item => item.target.sessionId))

  // A manifest lookup must prove the same direct recipient, replay scope
  // and immutable spawn assignment as delivery of the question itself.
  const questionExport = (auth, { hello, eventId, eventSha256 }) => {
    validateContract('uuid', eventId)
    validateContract('digest', eventSha256)
    const negotiated = checkHello(hello, createHello(peerId, Date.now()), auth.peerId)
    return identities.withPeerDelivery(auth, authorize => transaction(state => {
      const record = state.outbox['event:' + peerId + ':' + eventId]
      const event = record?.envelope
      demand(event?.type === 'question' && event.payload.state === 'pending' &&
        record.recipients.includes(auth.peerId) && contentDigest(event) === eventSha256 &&
        event.payload.content.sourcePeerId === peerId, 'Question unavailable', 'workspace_denied')
      fenceEnvelope(state, event)
      demand(BigInt(event.sequence) > BigInt(state.floors[keyOf(event)]?.sequence || '0'),
        'Question below replay floor', 'replay_unavailable')
      const { command } = eventCommand(state, event, auth.peerId, 'inbound')
      const item = { envelope: event }
      validateDelivery(item, peerId, auth.peerId, negotiated)
      authorize(item, command)
      return { id: event.payload.content.manifestId, content: event.payload.content, action: 'manifest',
        workspaceId: event.target.workspaceId, remoteWorkspaceId: command.issuer.workspaceId,
        targetAlias: event.target.workspaceAlias }
    }))
  }

  return { snapshot, refuse, status, queuedSessions, questionExport }
}

module.exports = { createControlLedger }
