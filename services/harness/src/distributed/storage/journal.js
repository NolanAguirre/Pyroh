const { PROTOCOL, STATES, DEFAULTS, validateContract, validateSequence, contentDigest } = require('../contracts')
const { demand, copy, same, keyOf, cursorOf, putOutbox, randomUUID, page } = require('./state')
const { initializeOwnership, fenceEnvelope } = require('./fence')

const appendEvents = (state, templates, recipients, now, reconciliation = null) => templates.map(template => {
  fenceEnvelope(state, template, reconciliation)
  demand(template.owner.peerId === state.peerId, 'Only the local owner can append events', 'wrong_owner')
  const key = keyOf(template)
  const stream = state.events[key] ||= { target: copy(template.target), owner: copy(template.owner), ancestry: copy(template.ancestry), sequence: '0', records: [] }
  demand(stream.target.workspaceId === template.target.workspaceId && same(stream.ancestry, template.ancestry), 'Event aggregate binding changed', 'id_conflict')
  const existing = stream.records.find(item => item.event.id === template.id)
  if (existing) {
    demand(same(existing.event, { ...template, sequence: existing.event.sequence }), 'Event ID conflict', 'id_conflict')
    return existing.event
  }
  demand(!Object.values(state.events).some(other => other.records.some(item => item.event.id === template.id)), 'Event ID already used', 'id_conflict')
  const sequence = validateSequence(String(BigInt(stream.sequence) + 1n))
  if (template.sequence !== undefined) demand(template.sequence === sequence, 'Event sequence was already allocated or is stale', 'sequence_gap')
  const event = validateContract('event', { ...template, sequence })
  if (event.type === 'completion') {
    const result = event.payload
    const previous = state.results[result.resultId]
    demand(!previous || previous.sha256 === contentDigest(result), 'Terminal result changed', 'id_conflict')
    demand(!Object.values(state.results).some(item => item.result.resultId !== result.resultId &&
      item.result.child.sessionId === result.child.sessionId && item.result.child.runId === result.child.runId),
    'Run already has a terminal result', 'id_conflict')
    state.results[result.resultId] ||= { result: copy(result), sha256: contentDigest(result), recordedAt: now, eventId: event.id }
  }
  stream.sequence = sequence
  stream.records.push({ event: copy(event), sha256: contentDigest(event), committedAt: now, recipients: [...new Set(recipients)].sort(), acknowledgedBy: [] })
  putOutbox(state, event, recipients, now)
  return event
})

const receiptEvent = (state, entry, now) => {
  if (entry.direction !== 'inbound') return
  const { command, receipt } = entry
  appendEvents(state, [{ protocol: command.protocol, kind: 'event', id: randomUUID(), type: 'command_outcome',
    correlationId: command.correlationId, causationId: command.id,
    issuer: { peerId: state.peerId, workspaceId: command.target.workspaceId, sessionId: command.target.sessionId, runId: receipt.effectRunId },
    target: command.target, owner: command.owner, ancestry: command.ancestry, syncBoundary: null,
    occurredAt: now, native: null,
    payload: { commandId: command.id, outcome: receipt.outcome, reason: receipt.reason, at: receipt.at,
      effectRunId: receipt.effectRunId, resultId: receipt.resultId },
  }], entry.recipients, now, entry.effectIntent ? entry : null)
}

const applyTransition = (state, { target, owner, protocol = PROTOCOL, expectedRevision, patch }, reconciliation = null) => {
  fenceEnvelope(state, { target, owner, protocol }, reconciliation)
  validateContract('target', target)
  validateContract('owner', owner)
  demand(owner.peerId === state.peerId && target.peerId === state.peerId, 'Only the owner can change application state', 'wrong_owner')
  const key = keyOf({ target, owner })
  const aggregate = state.aggregates[key]
  demand(aggregate && aggregate.revision === expectedRevision, 'Application revision changed', 'stale_state')
  demand(aggregate.target.workspaceId === target.workspaceId, 'Application workspace changed', 'workspace_denied')
  demand(patch && Object.keys(patch).every(name => ['state', 'runId', 'data'].includes(name)), 'Invalid application patch')
  if (patch.state !== undefined) demand(STATES.includes(patch.state) && patch.state !== 'absent', 'Invalid application state')
  if (patch.runId !== undefined && patch.runId !== null) validateContract('uuid', patch.runId)
  Object.assign(aggregate, copy(patch), { revision: aggregate.revision + 1 })
  return aggregate
}

const createJournal = ({ transaction, peerId, identities }) => {
  // Epoch-one binding initializes canonical storage. Later identity bindings
  // are projections and may only locate the aggregate installed by activation.
  const bindAggregate = ({ localSessionId, state: initialState = 'idle', runId = null, data = null, workspaceAlias = 'local' }) => {
    const binding = identities.getSession(localSessionId)
    demand(binding && binding.owner.peerId === peerId, 'A local identity binding is required', 'wrong_owner')
    demand(STATES.includes(initialState) && initialState !== 'absent', 'Invalid initial state')
    if (runId !== null) validateContract('uuid', runId)
    const aggregate = transaction(state => {
      const target = { ...binding.ref, workspaceAlias: binding.ownershipLocation?.workspaceAlias || workspaceAlias, runId }
      const key = keyOf({ target, owner: binding.owner })
      const current = initializeOwnership(state, { target, owner: binding.owner, ancestry: binding.ancestry, origin: binding.origin })
      demand(same({ peerId: current.current.peerId, epoch: current.current.epoch }, binding.owner) &&
        current.current.workspaceId === target.workspaceId, 'Identity projection is stale', 'stale_epoch')
      demand(same(current.origin, binding.origin) && same(current.ancestry, binding.ancestry), 'Immutable identity changed', 'id_conflict')
      const mapping = { localSessionId, localWorkspaceId: binding.localWorkspaceId }
      demand(!state.ownershipBindings[target.sessionId] || same(state.ownershipBindings[target.sessionId], mapping), 'Local mapping changed', 'id_conflict')
      state.ownershipBindings[target.sessionId] = mapping
      const existing = state.aggregates[key]
      if (existing) {
        demand(existing.localSessionId === localSessionId && same(existing.ancestry, binding.ancestry), 'Aggregate binding conflict', 'id_conflict')
        return existing
      }
      demand(current.current.epoch === 1 && current.phase === 'active', 'Only activation can install a successor aggregate', 'stale_epoch')
      return state.aggregates[key] = { target, owner: binding.owner, ancestry: binding.ancestry, localSessionId,
        state: initialState, runId, data: copy(data), revision: 0, activeEffect: null }
    })
    // Crash/retry repairs a lagging identity projection from committed storage.
    const committedState = transaction(state => state.ownership[binding.ref.sessionId])
    identities.projectOwnership({ committedState, localSessionId, localWorkspaceId: binding.localWorkspaceId })
    return aggregate
  }
  const commitTransition = ({ target, owner, protocol = PROTOCOL, expectedRevision, patch, events, recipients }) => transaction(state => {
    demand(Array.isArray(events) && events.length > 0, 'A transition requires its outbox events')
    demand(events.every(event => keyOf(event) === keyOf({ target, owner })), 'Transition event changed aggregate')
    const aggregate = applyTransition(state, { target, owner, protocol, expectedRevision, patch })
    const committed = appendEvents(state, events, recipients, Date.now())
    return { aggregate, events: committed }
  })
  const getAggregate = ({ target, owner }) => transaction(state => state.aggregates[keyOf({ target, owner })] || null)
  const listOutbox = options => transaction(state => page(Object.values(state.outbox), options))
  const acknowledgeTransport = ({ id, peerId: recipient, receipt }) => transaction(state => {
    const item = state.outbox[id]
    demand(item && item.recipients.includes(recipient), 'Unknown outbox recipient')
    // Broker/HTTP delivery acknowledgement is not an application receipt.
    item.transportReceipts[recipient] = { receipt: copy(receipt), at: Date.now() }
    return item
  })
  const acknowledgeApplication = ({ id, peerId: recipient, receipt }) => transaction(state => {
    const item = state.outbox[id]
    demand(item && item.recipients.includes(recipient), 'Unknown outbox recipient')
    const envelope = item.envelope
    if (envelope.kind === 'command') {
      validateContract('receipt', receipt)
      demand(receipt.commandId === envelope.id && receipt.issuerPeerId === envelope.issuer.peerId &&
        receipt.commandSha256 === contentDigest(envelope) && same(receipt.target, envelope.target) && same(receipt.owner, envelope.owner),
      'Application receipt does not match command', 'id_conflict')
    } else {
      validateContract('cursor', receipt)
      demand(same({ ...receipt, sequence: envelope.sequence }, cursorOf(envelope, envelope.sequence)) &&
        BigInt(receipt.sequence) >= BigInt(envelope.sequence), 'Application cursor does not cover event')
    }
    item.applicationReceipts[recipient] = { receipt: copy(receipt), at: Date.now() }
    const record = envelope.kind === 'event' && state.events[keyOf(envelope)]?.records.find(record => record.event.id === envelope.id)
    if (record && !record.acknowledgedBy.includes(recipient)) record.acknowledgedBy.push(recipient)
    return item
  })
  return { bindAggregate, commitTransition, getAggregate, listOutbox, acknowledgeTransport, acknowledgeApplication }
}

module.exports = { createJournal, appendEvents, receiptEvent, applyTransition }
