const { PROTOCOL, HANDOFF_PROTOCOL, DEFAULTS, OUTCOME_TRANSITIONS, validateContract, contentDigest, commandKey, resultDeliveryKey } = require('../contracts')
const { demand, copy, same, keyOf, cursorKey, cursorOf, commandFloorKey, page } = require('./state')
const { terminal, commandEntry } = require('./commands')
const { fenceEnvelope, fenceReplica } = require('./fence')

// Remote ingestion is an INTERNAL API. The transport must supply a synchronous
// authorization fence covering owner identity AND the explicitly mapped local
// workspace. Card 02's authorizeReplay guards serving local history, not remote
// event ingestion. No authentication-only or implicitly trusted fallback exists.
const createReplay = ({ transaction, identities, withAuthorizedReplica, verifySnapshot }) => {
  const authorizedReplica = (context, envelope, change) => {
    demand(typeof withAuthorizedReplica === 'function', 'Remote replica authorization fence is not configured', 'workspace_denied')
    let called = false
    const result = withAuthorizedReplica(context, envelope, () => {
      demand(!called, 'Replica fence must invoke storage exactly once')
      called = true
      return change()
    })
    demand(called && !result?.then, 'Replica authorization must be synchronous')
    return result
  }
  const acceptEvent = ({ context, event }) => {
    validateContract('event', event)
    return authorizedReplica(context, event, () => transaction(state => {
      demand(event.owner.peerId !== state.peerId, 'Remote events cannot replace local owner state', 'wrong_owner')
      fenceReplica(state, event)
      const key = keyOf(event)
      const floor = state.floors[key]?.sequence || '0'
      demand(BigInt(event.sequence) > BigInt(floor), 'Event is below retained floor', 'replay_unavailable')
      const digest = contentDigest(event)
      const existing = state.inbox[event.id]
      if (existing) {
        demand(existing.sha256 === digest, 'Event ID conflict', 'id_conflict')
        return { accepted: true, applied: existing.appliedAt !== null, cursor: state.cursors[key] || cursorOf(event, '0') }
      }
      const cursor = state.cursors[key] || cursorOf(event, '0')
      demand(BigInt(event.sequence) > BigInt(cursor.sequence), 'An applied sequence cannot acquire a new identity', 'id_conflict')
      demand(!Object.values(state.inbox).some(item => keyOf(item.event) === key && item.event.sequence === event.sequence), 'Sequence identity conflict', 'id_conflict')
      state.inbox[event.id] = { event: copy(event), sha256: digest, receivedAt: Date.now(), appliedAt: null }
      return { accepted: true, applied: false, cursor, reason: BigInt(event.sequence) === BigInt(cursor.sequence) + 1n ? 'none' : 'sequence_gap' }
    }))
  }
  // Apply metadata only. Any native side effect must be reserved through the
  // command/effect APIs, never launched from a replay callback.
  const applyNextEvent = ({ context, cursor: requested, data }) => {
    validateContract('cursor', requested)
    const key = cursorKey(requested)
    const pending = transaction(state => Object.values(state.inbox).find(item => keyOf(item.event) === key &&
      BigInt(item.event.sequence) === BigInt((state.cursors[key] || requested).sequence) + 1n) || null)
    if (!pending) return null
    return authorizedReplica(context, pending.event, () => transaction(state => {
      const cursor = state.cursors[key] || { ...requested, sequence: '0' }
      demand(same(cursor, requested), 'Replay application cursor changed', 'stale_state')
      const item = state.inbox[pending.event.id]
      demand(item && !item.appliedAt && BigInt(item.event.sequence) === BigInt(cursor.sequence) + 1n, 'Replay gap', 'sequence_gap')
      const event = item.event
      fenceReplica(state, event)
      const aggregate = state.aggregates[key] ||= { target: event.target, owner: event.owner, ancestry: event.ancestry,
        localSessionId: null, state: 'absent', runId: null, data: null, revision: 0, activeEffect: null }
      demand(same(aggregate.ancestry, event.ancestry), 'Replica ancestry changed', 'id_conflict')
      demand(aggregate.target.workspaceId === event.target.workspaceId, 'Replica workspace changed', 'workspace_denied')
      if (event.type === 'session_state') Object.assign(aggregate, { state: event.payload.state, runId: event.payload.runId })
      if (data !== undefined) aggregate.data = copy(data)
      aggregate.revision += 1
      if (event.type === 'completion') {
        const result = event.payload
        const existing = state.results[result.resultId]
        demand(!existing || existing.sha256 === contentDigest(result), 'Terminal result changed', 'id_conflict')
        state.results[result.resultId] ||= { result: copy(result), sha256: contentDigest(result), recordedAt: Date.now() }
      }
      if (event.type === 'command_outcome') {
        const entry = Object.values(state.commands).find(entry => entry.direction === 'outbound' && entry.command.id === event.payload.commandId)
        if (entry) {
          demand(keyOf(entry.command) === key, 'Outcome changed command owner', 'wrong_owner')
          // The full receipt is exchanged separately. An event alone cannot
          // invent native receipt IDs or mark a transport acknowledgement done.
          entry.observedOutcome = copy(event.payload)
        }
      }
      item.appliedAt = Date.now()
      state.cursors[key] = cursorOf(event, event.sequence)
      return { cursor: state.cursors[key], aggregate, event }
    }))
  }
  const acceptReceipt = ({ context, receipt }) => {
    validateContract('receipt', receipt)
    return authorizedReplica(context, receipt, () => transaction(state => {
      const entry = commandEntry(state, receipt.issuerPeerId, receipt.commandId)
      demand(entry.direction === 'outbound' && receipt.commandSha256 === entry.receipt.commandSha256 &&
        same(receipt.target, entry.command.target) && same(receipt.owner, entry.command.owner), 'Receipt identity conflict', 'id_conflict')
      if (terminal(entry.receipt)) {
        demand(same(entry.receipt, receipt), 'Terminal receipt changed', 'id_conflict')
        return entry.receipt
      }
      if (entry.receipt.outcome !== 'accepted' && receipt.updatedAt < entry.receipt.updatedAt) return entry.receipt
      if (entry.receipt.outcome !== 'accepted') {
        demand(receipt.outcome === entry.receipt.outcome || OUTCOME_TRANSITIONS[entry.receipt.outcome].includes(receipt.outcome), 'Invalid remote receipt transition', 'id_conflict')
        if (entry.receipt.outcome === 'executing' && receipt.outcome === 'pending') {
          demand(receipt.reason === 'execution_uncertain', 'Executing work cannot become an ordinary pending command', 'id_conflict')
        }
      }
      // Outbound replicas may miss intermediate receipts during a partition.
      // The owner, never the transport, is authoritative for completion.
      entry.receipt = copy(receipt)
      if (terminal(receipt)) entry.terminalAt = Date.now()
      const recipient = entry.command.owner.peerId
      if (!entry.acknowledgedBy.includes(recipient)) entry.acknowledgedBy.push(recipient)
      const outbox = state.outbox[`command:${entry.command.issuer.peerId}:${entry.command.id}`]
      if (outbox) outbox.applicationReceipts[recipient] = { receipt: copy(receipt), at: Date.now() }
      return receipt
    }))
  }
  const acceptCancellation = ({ context, intent }) => {
    validateContract('cancellationIntent', intent)
    return authorizedReplica(context, intent, () => transaction(state => {
      const key = `${intent.issuer.peerId}:${intent.commandId}`
      const existing = state.cancellations[key]
      if (existing) {
        demand(existing.intent.commandSha256 === intent.commandSha256 && same(existing.intent.scope, intent.scope) &&
          same(existing.intent.owner, intent.owner) && same(existing.intent.target, intent.target), 'Cancellation identity conflict', 'id_conflict')
        return existing
      }
      // Reconnect is allowed beyond TTL, but never authorizes a new live stop.
      return state.cancellations[key] = { intent: copy(intent), clearedBy: null }
    }))
  }
  const replay = ({ auth, request }) => {
    const ticket = identities.authorizeReplay(auth, request)
    return identities.withAuthorizedEffect(ticket.id, request, () => transaction(state => {
      const wire = request.replay
      const after = { ownerPeerId: wire.ownerPeerId, sessionId: wire.sessionId, epoch: wire.epoch, sequence: wire.afterSequence }
      const key = cursorKey(after)
      const stream = state.events[key]
      demand(!stream || stream.target.workspaceId === wire.workspaceId, 'Replay workspace changed', 'workspace_denied')
      const floor = state.floors[key]?.sequence || '0'
      const snapshots = Object.values(state.snapshots).filter(item => cursorKey(item.ref.cursor) === key)
        .sort((a, b) => BigInt(a.ref.cursor.sequence) > BigInt(b.ref.cursor.sequence) ? -1 : 1)
      const response = { protocol: PROTOCOL, after, through: after, events: [], next: null, snapshot: null, reason: 'none' }
      if (BigInt(after.sequence) < BigInt(floor) || !stream) {
        response.snapshot = snapshots[0]?.ref || null
        response.reason = response.snapshot ? 'none' : 'replay_unavailable'
        return validateContract('replayPage', response)
      }
      demand(BigInt(after.sequence) <= BigInt(stream.sequence), 'Requested cursor is ahead of owner', 'sequence_gap')
      for (const record of stream.records.filter(item => BigInt(item.event.sequence) > BigInt(after.sequence))) {
        if (response.events.length === wire.limit) break
        demand(BigInt(record.event.sequence) === BigInt(response.through.sequence) + 1n, 'Retained journal is not contiguous', 'replay_unavailable')
        const next = { ...response, events: [...response.events, record.event], through: cursorOf(record.event, record.event.sequence) }
        // Reserve room for next cursor and protocol framing.
        if (Buffer.byteLength(JSON.stringify(next)) > DEFAULTS.maxReplayPageBytes - 2048) break
        response.events.push(record.event)
        response.through = next.through
      }
      if (BigInt(response.through.sequence) < BigInt(stream.sequence)) response.next = response.through
      return validateContract('replayPage', response)
    }))
  }

  const prepareSnapshot = ({ target, owner, protocol = PROTOCOL }) => transaction(state => {
    fenceEnvelope(state, { target, owner, protocol })
    const key = keyOf({ target, owner })
    demand(owner.peerId === state.peerId && state.aggregates[key], 'Local owner snapshot required', 'wrong_owner')
    const payload = { version: 1, cursor: cursorOf({ target, owner }, state.events[key]?.sequence || '0'),
      aggregate: state.aggregates[key],
      receipts: Object.values(state.commands).filter(entry => keyOf(entry.command) === key).map(entry => entry.receipt),
      cancellations: Object.values(state.cancellations).filter(item => item.intent.target.sessionId === target.sessionId),
      results: Object.values(state.results).filter(item => item.result.child.sessionId === target.sessionId),
      deliveries: Object.values(state.deliveries).filter(item => item.result.parent?.sessionId === target.sessionId),
    }
    return { payload, sha256: contentDigest(payload) }
  })
  // Card 06 owns the manifest bytes. verifySnapshot must hash-check the
  // materialized payload against that manifest, not confuse manifest hash with
  // payload hash. Snapshot preparation and persistence may be retried freely.
  const saveSnapshot = ({ snapshot, payload, protocol = PROTOCOL }) => {
    validateContract('snapshotRef', snapshot)
    demand(typeof verifySnapshot === 'function', 'Snapshot content verifier is not configured', 'content_invalid')
    demand(verifySnapshot(snapshot, payload) === true, 'Snapshot content did not verify', 'content_invalid')
    return transaction(state => {
      const key = cursorKey(snapshot.cursor)
      fenceEnvelope(state, { ...payload.aggregate, protocol })
      demand(snapshot.cursor.ownerPeerId === state.peerId && same(snapshot.cursor, payload.cursor), 'Snapshot cursor mismatch', 'wrong_owner')
      demand(payload.version === 1 && keyOf(payload.aggregate) === key &&
        BigInt(snapshot.cursor.sequence) <= BigInt(state.events[key]?.sequence || '0'), 'Invalid snapshot aggregate')
      const existing = state.snapshots[snapshot.snapshotId]
      const record = { ref: copy(snapshot), sha256: contentDigest(payload), payload: copy(payload), savedAt: Date.now() }
      demand(!existing || existing.sha256 === record.sha256 && same(existing.ref, snapshot), 'Snapshot identity conflict', 'id_conflict')
      return state.snapshots[snapshot.snapshotId] ||= record
    })
  }
  const installSnapshot = ({ context, snapshot, payload, protocol = PROTOCOL }) => {
    validateContract('snapshotRef', snapshot)
    return authorizedReplica(context, snapshot, () => {
      demand(typeof verifySnapshot === 'function' && verifySnapshot(snapshot, payload) === true, 'Snapshot content did not verify', 'content_invalid')
      return transaction(state => {
        const key = cursorKey(snapshot.cursor)
        demand(snapshot.cursor.ownerPeerId !== state.peerId, 'Remote snapshot cannot overwrite local owner state', 'wrong_owner')
        demand(payload.version === 1 && same(payload.cursor, snapshot.cursor) && keyOf(payload.aggregate) === key, 'Snapshot payload cursor mismatch')
        fenceReplica(state, { ...payload.aggregate, protocol })
        demand(BigInt(snapshot.cursor.sequence) >= BigInt(state.cursors[key]?.sequence || '0'), 'Snapshot is older than applied history', 'stale_state')
        demand(!Object.values(state.commands).some(entry => keyOf(entry.command) === key && !terminal(entry.receipt)), 'Snapshot would cross unacknowledged work', 'owner_busy')
        demand(!state.aggregates[key]?.activeEffect, 'Snapshot would overwrite an effect', 'owner_busy')
        for (const cancellation of payload.cancellations) {
          validateContract('cancellationIntent', cancellation.intent)
          demand(cancellation.intent.target.sessionId === snapshot.cursor.sessionId, 'Snapshot cancellation changed session')
          const id = `${cancellation.intent.issuer.peerId}:${cancellation.intent.commandId}`
          const existing = state.cancellations[id]
          demand(!existing || existing.intent.commandSha256 === cancellation.intent.commandSha256, 'Snapshot cancellation conflict', 'id_conflict')
          state.cancellations[id] = copy(cancellation)
        }
        for (const item of payload.results) {
          validateContract('result', item.result)
          demand(item.result.child.sessionId === snapshot.cursor.sessionId && item.sha256 === contentDigest(item.result), 'Snapshot result mismatch')
          const previous = state.results[item.result.resultId]
          demand(!previous || previous.sha256 === item.sha256, 'Snapshot terminal result conflict', 'id_conflict')
          state.results[item.result.resultId] ||= copy(item)
        }
        for (const delivery of payload.deliveries) {
          demand([resultDeliveryKey(delivery.result), resultDeliveryKey(delivery.result, HANDOFF_PROTOCOL)].includes(delivery.key) &&
            delivery.result.parent.sessionId === snapshot.cursor.sessionId, 'Snapshot delivery mismatch')
          const previous = state.deliveries[delivery.key]
          demand(!previous || same(previous, delivery), 'Snapshot delivery conflict', 'id_conflict')
          state.deliveries[delivery.key] ||= copy(delivery)
        }
        for (const receipt of payload.receipts) {
          validateContract('receipt', receipt)
          demand(keyOf(receipt) === key, 'Snapshot receipt changed aggregate')
          const entry = state.commands[`${receipt.issuerPeerId}:${receipt.commandId}`]
          if (entry) demand(same(entry.receipt, receipt), 'Snapshot cannot overwrite a local receipt', 'id_conflict')
        }
        state.aggregates[key] = { ...copy(payload.aggregate), localSessionId: null, activeEffect: null }
        state.cursors[key] = copy(snapshot.cursor)
        state.floors[key] = { sequence: snapshot.cursor.sequence, snapshotId: snapshot.snapshotId, agreedBy: [], updatedAt: Date.now() }
        state.snapshots[snapshot.snapshotId] = { ref: copy(snapshot), sha256: contentDigest(payload), payload: copy(payload), savedAt: Date.now() }
        for (const [id, item] of Object.entries(state.inbox)) {
          if (keyOf(item.event) === key && BigInt(item.event.sequence) <= BigInt(snapshot.cursor.sequence)) delete state.inbox[id]
        }
        return snapshot.cursor
      })
    })
  }

  const agreeReplayFloor = ({ cursor, snapshotId, recipients }) => transaction(state => {
    validateContract('cursor', cursor)
    const key = cursorKey(cursor)
    const snapshot = state.snapshots[snapshotId]
    demand(snapshot && cursorKey(snapshot.ref.cursor) === key && BigInt(snapshot.ref.cursor.sequence) >= BigInt(cursor.sequence), 'Floor requires a retained covering snapshot')
    demand(Array.isArray(recipients), 'Explicit floor agreements required')
    recipients.forEach(peer => validateContract('uuid', peer))
    demand(BigInt(cursor.sequence) >= BigInt(state.floors[key]?.sequence || '0'), 'Replay floor cannot move backwards')
    const stream = state.events[key]
    demand(stream && BigInt(cursor.sequence) <= BigInt(stream.sequence), 'Floor exceeds journal')
    for (const record of stream.records.filter(item => BigInt(item.event.sequence) <= BigInt(cursor.sequence))) {
      demand(record.recipients.every(peer => recipients.includes(peer) && record.acknowledgedBy.includes(peer)), 'Recipients have not applied the floor', 'owner_busy')
    }
    return state.floors[key] = { sequence: cursor.sequence, snapshotId, agreedBy: [...new Set(recipients)].sort(), updatedAt: Date.now() }
  })
  const agreeCommandFloor = ({ issuerPeerId, ownerPeerId, workspaceId, issuedThrough, recipients }) => transaction(state => {
    for (const value of [issuerPeerId, ownerPeerId, workspaceId]) validateContract('uuid', value)
    demand(Number.isSafeInteger(issuedThrough) && issuedThrough >= 0 && issuedThrough <= Date.now(), 'Invalid command floor')
    demand(Array.isArray(recipients), 'Explicit command floor agreements required')
    recipients.forEach(peer => validateContract('uuid', peer))
    const key = `${issuerPeerId}:${ownerPeerId}:${workspaceId}`
    demand(issuedThrough >= (state.commandFloors[key]?.issuedThrough ?? -1), 'Command floor cannot move backwards')
    for (const entry of Object.values(state.commands).filter(entry => commandFloorKey(entry.command) === key && entry.command.issuedAt <= issuedThrough)) {
      demand(terminal(entry.receipt) && entry.recipients.every(peer => recipients.includes(peer) && entry.acknowledgedBy.includes(peer)), 'Command floor crosses pending or unacknowledged work', 'owner_busy')
    }
    return state.commandFloors[key] = { issuerPeerId, ownerPeerId, workspaceId, issuedThrough,
      agreedBy: [...new Set(recipients)].sort(), updatedAt: Date.now() }
  })
  const collect = () => transaction(state => {
    const now = Date.now()
    const removed = { events: 0, commands: 0, inbox: 0, snapshots: 0, outbox: 0, transfers: 0 }
    for (const [key, stream] of Object.entries(state.events)) {
      stream.records = stream.records.filter(record => {
        const eligible = BigInt(record.event.sequence) <= BigInt(state.floors[key]?.sequence || '0') &&
          now - record.committedAt >= DEFAULTS.replayRetentionMs && record.recipients.every(peer => record.acknowledgedBy.includes(peer))
        if (eligible) removed.events += 1
        return !eligible
      })
    }
    for (const [key, entry] of Object.entries(state.commands)) {
      if (!terminal(entry.receipt) || entry.ticketId && !entry.authorizationFinishedAt || now - entry.terminalAt < DEFAULTS.terminalReceiptRetentionMs ||
        !entry.recipients.every(peer => entry.acknowledgedBy.includes(peer)) ||
        entry.command.issuedAt > (state.commandFloors[commandFloorKey(entry.command)]?.issuedThrough ?? -1)) continue
      // Compact receipts retain global logical command identity across owner
      // and workspace changes. Capacity backpressure never evicts these keys.
      const tombstone = { receipt: copy(entry.receipt), direction: entry.direction,
        sessionId: entry.command.target.sessionId, issuerSessionId: entry.command.issuer.sessionId || null }
      demand(!state.commandTombstones[key] || same(state.commandTombstones[key], tombstone), 'Command tombstone changed', 'id_conflict')
      state.commandTombstones[key] = tombstone
      delete state.commands[key]
      removed.commands += 1
    }
    for (const [id, item] of Object.entries(state.inbox)) {
      if (item.appliedAt !== null && now - item.receivedAt >= DEFAULTS.replayRetentionMs &&
        BigInt(item.event.sequence) <= BigInt(state.floors[keyOf(item.event)]?.sequence || '0')) {
        delete state.inbox[id]
        removed.inbox += 1
      }
    }
    for (const [id, item] of Object.entries(state.outbox)) {
      const envelope = item.envelope
      const complete = item.recipients.every(peer => item.applicationReceipts[peer])
      const retained = envelope.kind === 'command' ? state.commands[commandKey(envelope)]
        : state.events[keyOf(envelope)]?.records.some(record => record.event.id === envelope.id)
      if (complete && !retained) {
        delete state.outbox[id]
        removed.outbox += 1
      }
    }
    for (const [id, snapshot] of Object.entries(state.snapshots)) {
      const key = cursorKey(snapshot.ref.cursor)
      const newer = Object.values(state.snapshots).some(other => cursorKey(other.ref.cursor) === key &&
        BigInt(other.ref.cursor.sequence) > BigInt(snapshot.ref.cursor.sequence))
      if (newer && state.floors[key]?.snapshotId !== id && now - snapshot.savedAt >= DEFAULTS.snapshotRetentionMs) {
        delete state.snapshots[id]
        removed.snapshots += 1
      }
    }
    // Pending work and terminal result/continuation/cancellation keys never
    // expire by age. Their retained payload refs also pin transfer metadata.
    const retained = JSON.stringify({ commands: state.commands, events: state.events, inbox: state.inbox,
      snapshots: state.snapshots, results: state.results, deliveries: state.deliveries,
      ownershipHandoffs: state.ownershipHandoffs, ownershipCheckpoints: state.ownershipCheckpoints })
    for (const [id, transfer] of Object.entries(state.transfers)) {
      if (transfer.state !== 'complete' && transfer.references.length === 0 && !retained.includes(transfer.content.manifestId) &&
        now - transfer.updatedAt >= DEFAULTS.orphanContentRetentionMs) {
        delete state.transfers[id]
        removed.transfers += 1
      }
    }
    return removed
  })
  const getReplayState = ({ cursor }) => transaction(state => {
    const key = cursorKey(validateContract('cursor', cursor))
    return { cursor: state.cursors[key] || { ...cursor, sequence: '0' }, head: state.events[key]?.sequence || '0',
      floor: state.floors[key] || null, snapshots: Object.values(state.snapshots).filter(item => cursorKey(item.ref.cursor) === key).map(item => item.ref) }
  })
  const listInbox = options => transaction(state => page(Object.values(state.inbox), options))
  const getSnapshot = snapshotId => transaction(state => state.snapshots[snapshotId] || null)
  const getCommandFloor = ({ issuerPeerId, ownerPeerId, workspaceId }) => transaction(state => {
    for (const value of [issuerPeerId, ownerPeerId, workspaceId]) validateContract('uuid', value)
    return state.commandFloors[`${issuerPeerId}:${ownerPeerId}:${workspaceId}`] || null
  })
  return { acceptEvent, applyNextEvent, acceptReceipt, acceptCancellation, replay, prepareSnapshot, saveSnapshot, installSnapshot,
    agreeReplayFloor, agreeCommandFloor, collect, getReplayState, listInbox, getSnapshot, getCommandFloor }
}

module.exports = { createReplay }
