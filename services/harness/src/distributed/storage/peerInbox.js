const { commandTimeOutcome, commandKey } = require('../contracts')
const { peerFiles } = require('../peers/files')
const { terminal, changeReceipt, blockingCancellation, commandEntry } = require('./commands')
const { demand, same, keyOf, cursorOf } = require('./state')
const { eventCommand } = require('./peerJournal')
const { fenceEnvelope, fenceReplica } = require('./fence')

const nextSequence = (state, event) => {
  const key = keyOf(event)
  return BigInt(state.cursors[key]?.sequence || '0') + 1n
}

// A transport cursor must not skip a missing event while its application
// cursor is waiting for a handler. The inbox itself covers unapplied history.
const checkSequence = (state, event) => {
  if (state.inbox[event.id] || BigInt(event.sequence) <= nextSequence(state, event)) return
  const previous = Object.values(state.inbox).some(item => keyOf(item.event) === keyOf(event) &&
    BigInt(item.event.sequence) + 1n === BigInt(event.sequence))
  demand(previous, 'Direct history has a gap', 'replay_unavailable')
}

const checkAssignments = (state, items) => {
  const sessions = new Map()
  for (const { envelope } of items) {
    const session = envelope.target.sessionId
    const existing = sessions.get(session)
    demand(!existing || same(existing.owner, envelope.owner), 'Conflicting page owners', 'wrong_owner')
    sessions.set(session, envelope)
    fenceReplica(state, envelope)
  }
  for (const { command } of Object.values(state.commands)) {
    const incoming = sessions.get(command.target.sessionId)
    if (!incoming) continue
    demand((incoming.kind !== 'command' || command.issuer.peerId === incoming.issuer.peerId) &&
      same(command.owner, incoming.owner) && same(command.ancestry, incoming.ancestry) &&
      command.target.workspaceId === incoming.target.workspaceId &&
      command.target.workspaceAlias === incoming.target.workspaceAlias,
    'Session assignment changed', 'wrong_owner')
  }
}

const createPeerInbox = (context, replay, acceptPulledCommand) => {
  const { identities, transaction, fencedTransaction, peerId } = context

  // Admission joins all four storage paths in one commit. The identity
  // transaction surrounds this scope. No identity call occurs inside it.
  const acceptPulledPage = exchange => identities.withVerifiedPull(exchange,
    ({ page, tickets, offset, replica, authorizeEvent, saveTickets }) => {
      const files = peerFiles(context, page.hello.peerId)
      const progress = files.readProgress()
      demand(progress.cursor === page.after && progress.reason !== 'replay_unavailable', 'Stale page', 'stale_state')
      return fencedTransaction(state => checkAssignments(state, page.items), () => transaction(state => {
        for (const item of page.items) {
          const { envelope, intent, receipt } = item
          if (envelope.kind === 'command') {
            if (intent) replay.acceptCancellation({ context: replica, intent })
            acceptPulledCommand(state, envelope, tickets, offset)
          } else {
            const entry = eventCommand(state, envelope, peerId, 'outbound')
            authorizeEvent(item, entry.command)
            checkSequence(state, envelope)
            replay.acceptEvent({ context: replica, event: envelope })
            if (receipt) replay.acceptReceipt({ context: replica, receipt })
          }
        }
        checkAssignments(state, page.items)
        saveTickets()
        // A crash before the ACK must not allow offline dispatch to run
        // ahead of the next page of retained cancellation intents.
        if (!progress.more) files.writeProgress({ ...progress, more: true })
        return page.through
      }))
    })

  // Progress follows the durable lifecycle commit and remote ACK. Losing
  // either reply repeats the same admission against stored identities.
  const commitPeerCursor = exchange => identities.withVerifiedPull(exchange, ({ page, authorizeEvent }) => {
    const files = peerFiles(context, page.hello.peerId)
    const before = files.readProgress()
    demand(before.cursor === page.after && before.reason !== 'replay_unavailable', 'Stale cursor', 'stale_state')
    transaction(state => {
      for (const item of page.items) {
        const { envelope } = item
        if (envelope.kind === 'command') {
          const entry = state.commands[commandKey(envelope)]
          demand(entry?.direction === 'inbound' && same(entry.command, envelope), 'Command was not admitted', 'id_conflict')
        } else {
          demand(state.inbox[envelope.id] && same(state.inbox[envelope.id].event, envelope), 'Event was not admitted', 'id_conflict')
          authorizeEvent(item, eventCommand(state, envelope, peerId, 'outbound').command)
        }
      }
    })
    return files.writeProgress({ cursor: page.through, lastContactAt: Date.now(), reason: null, more: page.more })
  })

  const peerWork = remote => transaction(state => {
    const commands = Object.values(state.commands).filter(entry => entry.direction === 'inbound' &&
      entry.command.issuer.peerId === remote && !terminal(entry.receipt))
    const events = Object.values(state.inbox).filter(item => item.event.owner.peerId === remote && item.appliedAt === null &&
      BigInt(item.event.sequence) === nextSequence(state, item.event))
    return { commands, events }
  })

  const preparePeerCommand = ({ ticketId, command }) => {
    identities.reauthorize(ticketId, command)
    return identities.withAuthorizedEffect(ticketId, command, () => transaction(state => {
      const entry = commandEntry(state, command.issuer.peerId, command.id)
      demand(entry.direction === 'inbound' && entry.ticketId === ticketId && same(entry.command, command),
        'Command binding changed', 'id_conflict')
      if (terminal(entry.receipt) || entry.effectIntent?.state === 'dispatching' ||
          entry.receipt.reason === 'execution_uncertain') return false
      fenceEnvelope(state, command)
      const now = Date.now()
      const time = commandTimeOutcome(command, { now, clockOffsetMs: entry.clockOffsetMs })
      const cancel = blockingCancellation(state, command)
      if (!time && !cancel) return true
      if (entry.effectIntent) {
        demand(entry.effectIntent.state === 'reserved', 'Cannot cancel an uncertain effect', 'execution_uncertain')
        entry.effectIntent.state = 'cancelled'
        entry.effectIntent.completedAt = now
        const aggregate = state.aggregates[keyOf(command)]
        if (aggregate?.activeEffect === commandKey(command)) aggregate.activeEffect = null
        for (const delivery of Object.values(state.deliveries)) {
          if (delivery.effectKey === commandKey(command)) delivery.effectKey = null
        }
      }
      const outcome = cancel ? 'cancelled' : entry.effectIntent ? 'rejected' : time.outcome
      changeReceipt(state, entry, outcome, cancel ? 'cancel_intent' : time.reason, now)
      return false
    }))
  }

  const getCommandContent = (command, ref) => {
    const { ticketId, transfer } = transaction(state => {
      const entry = state.commands[commandKey(command)]
      demand(entry?.direction === 'inbound' && same(entry.command, command) && !terminal(entry.receipt),
        'Expected an active inbound command', 'workspace_denied')
      const transfer = state.transfers[ref.manifestId]
      demand(transfer?.direction === 'incoming' && transfer.state === 'complete' && same(transfer.content, ref) &&
        transfer.references.includes(`peer:${command.issuer.peerId}`) &&
        transfer.request.workspaceId === command.target.workspaceId &&
        transfer.request.remoteWorkspaceId === command.issuer.workspaceId &&
        transfer.request.targetAlias === command.target.workspaceAlias && transfer.proof?.manifestSha256 === ref.sha256,
      'Missing verified command transfer', 'content_pending')
      return { ticketId: entry.ticketId, transfer }
    })
    identities.reauthorize(transfer.ticketId, transfer.request)
    identities.authorizeCommandRead(ticketId, command, ref)
    return transfer
  }

  const currentEvent = event => transaction(state => {
    const item = state.inbox[event.id]
    demand(item?.appliedAt === null && same(item.event, event) && nextSequence(state, event) === BigInt(event.sequence),
      'Event is not next', 'sequence_gap')
    fenceReplica(state, event)
    return eventCommand(state, event, peerId, 'outbound').command
  })
  const preparePeerEvent = event => identities.withReplicaEvent(event, currentEvent(event), () => true)
  const applyPeerEvent = (event, data) => identities.withReplicaEvent(event, currentEvent(event), replica =>
    replay.applyNextEvent({ context: replica, cursor: cursorOf(event, String(BigInt(event.sequence) - 1n)), data }))

  return { acceptPulledPage, commitPeerCursor, peerWork, preparePeerCommand, getCommandContent, preparePeerEvent, applyPeerEvent }
}

module.exports = { createPeerInbox }
