const { DEFAULTS, validateSequence, validateContract, commandKey, contentDigest } = require('../contracts')
const { peerFiles } = require('../peers/files')
const { checkHello, createHello, weight, validateDelivery, expect } = require('../peers/protocol')
const { demand, same, keyOf, commandFloorKey } = require('./state')
const { fenceEnvelope, fenceReplica } = require('./fence')

// A remote event must refer to a session actually addressed by this issuer.
// Derive the issuer workspace and operation from the stored command, never
// from an untrusted event or an alias supplied in a GET.
const eventCommand = (state, event, issuer, direction) => {
  if (['completion', 'parent_delivery'].includes(event.type)) {
    return require('./resultBinding').resultCommand(state, event, issuer, direction)
  }
  const commandId = event.type === 'command_outcome' ? event.payload.commandId : null
  const entry = commandId ? state.commands[`${issuer}:${commandId}`] :
    Object.values(state.commands).find(entry => entry.direction === direction &&
      entry.command.issuer.peerId === issuer && keyOf(entry.command) === keyOf(event) &&
      entry.command.type === 'spawn') || Object.values(state.commands).find(entry =>
      entry.direction === direction && entry.command.issuer.peerId === issuer && keyOf(entry.command) === keyOf(event))
  demand(entry?.direction === direction, 'Missing direct command binding', 'workspace_denied')
  const { command } = entry
  demand(command.issuer.peerId === issuer && keyOf(command) === keyOf(event) &&
    command.target.workspaceId === event.target.workspaceId && command.target.workspaceAlias === event.target.workspaceAlias &&
    same(command.ancestry, event.ancestry) && event.issuer.peerId === event.owner.peerId &&
    event.issuer.workspaceId === event.target.workspaceId && event.issuer.sessionId === event.target.sessionId,
  'Event does not match the assigned session', 'wrong_owner')
  if (commandId) demand(same(command.target, event.target), 'Outcome target changed', 'wrong_owner')
  return entry
}

const delivery = (state, record, remote, negotiated, authorize) => {
  demand(record && record.recipients.includes(remote), 'Outbox entry unavailable', 'replay_unavailable')
  const { envelope } = record
  const item = { envelope }
  let entry
  if (envelope.kind === 'command') {
    const key = commandKey(envelope)
    entry = state.commands[key]
    demand(entry?.direction === 'outbound' && same(entry.command, envelope) && entry.recipients.includes(remote),
      'Command is not addressed to this peer', 'workspace_denied')
    fenceReplica(state, envelope)
    demand(envelope.issuedAt > (state.commandFloors[commandFloorKey(envelope)]?.issuedThrough ?? -1),
      'Command below floor', 'replay_unavailable')
    if (['stop', 'cancel'].includes(envelope.type)) item.intent = state.cancellations[key]?.intent
  } else {
    fenceEnvelope(state, envelope)
    demand(BigInt(envelope.sequence) > BigInt(state.floors[keyOf(envelope)]?.sequence || '0'),
      'Event below floor', 'replay_unavailable')
    entry = eventCommand(state, envelope, remote, 'inbound')
    // Older transitions are immutable events. Only the matching latest
    // transition carries the owner's full current application receipt.
    if (envelope.type === 'command_outcome' && entry.receipt.at === envelope.payload.at) {
      demand(entry.recipients.includes(remote), 'Wrong receipt recipient', 'workspace_denied')
      item.receipt = entry.receipt
    }
  }
  validateDelivery(item, state.peerId, remote, negotiated)
  authorize(item, entry.command)
  return item
}

const belowFloor = (state, remote, covered) => {
  for (const [key, floor] of Object.entries(state.floors)) {
    if (!floor.agreedBy.includes(remote) || floor.sequence === '0') continue
    if (!covered.some(row => row.aggregate === key && BigInt(row.sequence) >= BigInt(floor.sequence))) return true
  }
  const ids = new Set(covered.map(row => row.id))
  return Object.values(state.commandTombstones).some(({ receipt, direction }) =>
    direction === 'outbound' && receipt.owner.peerId === remote && !ids.has(`command:${state.peerId}:${receipt.commandId}`))
}

const createPeerJournal = context => {
  const { peerId, transaction, identities } = context
  const exchange = (auth, { hello, after, through, digest }, ack) => {
    validateSequence(after)
    if (ack) {
      validateSequence(through)
      validateContract('digest', digest)
      expect(BigInt(through) > BigInt(after) && BigInt(through) - BigInt(after) <= BigInt(DEFAULTS.maxReplayPageItems))
    }
    const recipient = auth.peerId
    const local = createHello(peerId, Date.now())
    const negotiated = checkHello(hello, local, recipient)
    return identities.withPeerDelivery(auth, authorize => transaction(state => {
      const files = peerFiles(context, recipient)
      // Assign a stable per-recipient position once, in outbox commit order.
      // Collection can remove a record but must never renumber later ones.
      const index = files.readIndex()
      const known = new Set(index.map(row => row.id))
      demand(BigInt(after) <= BigInt(index.length) && !belowFloor(state, recipient, index.slice(0, Number(after))),
        'Delivery history unavailable', 'replay_unavailable')
      const saved = index.length
      if (ack) expect(BigInt(through) <= BigInt(saved))
      else {
        for (const { id, recipients, envelope } of Object.values(state.outbox)) {
          if (!recipients.includes(recipient) || known.has(id)) continue
          index.push(envelope.kind === 'event' ? { id, aggregate: keyOf(envelope), sequence: envelope.sequence } : { id })
        }
      }
      const page = { hello: local, recipient, after, through: after, items: [], more: false }
      const end = ack ? Number(through) : index.length
      let position = Number(after)
      let count = 0
      let bytes = Buffer.byteLength(JSON.stringify(page)) + DEFAULTS.maxSequence.length
      while (position < end && count < DEFAULTS.maxReplayPageItems) {
        const record = state.outbox[index[position].id]
        const item = delivery(state, record, recipient, negotiated, authorize)
        const size = Buffer.byteLength(JSON.stringify(item)) + 1
        if (bytes + size > DEFAULTS.maxReplayPageBytes || count + weight(item) > DEFAULTS.maxReplayPageItems) break
        count += weight(item)
        bytes += size
        page.items.push(item)
        position += 1
      }
      page.through = String(position)
      page.more = position < end
      if (!ack) {
        expect(!page.more || page.items.length)
        if (position > saved) files.writeIndex(index.slice(0, position))
        return page
      }
      // Rebuild and reauthorize the entire range before recording any ACK.
      // A changing receipt requires a fresh pull. Never treat an inbox ACK as
      // proof that an event has been applied or a command has executed.
      demand(page.through === through && contentDigest(page.items) === digest, 'Stale acknowledgement', 'id_conflict')
      page.items.forEach(({ receipt }, offset) => {
        const record = state.outbox[index[Number(after) + offset].id]
        record.transportReceipts[recipient] ||= { receipt: { cursor: String(Number(after) + offset + 1) }, at: Date.now() }
        if (receipt) {
          const entry = state.commands[`${recipient}:${receipt.commandId}`]
          if (!entry.acknowledgedBy.includes(recipient)) entry.acknowledgedBy.push(recipient)
        }
      })
      return { hello: local, recipient, through, digest }
    }))
  }

  // Use exactly the outbox delivery fence for content discovery too. A peer
  // cannot name a blob, choose a mapping or request another peer's command.
  const getCommandExport = (auth, { hello, commandId, commandSha256 }) => {
    validateContract('uuid', commandId)
    validateContract('digest', commandSha256)
    const negotiated = checkHello(hello, createHello(peerId, Date.now()), auth.peerId)
    return identities.withPeerDelivery(auth, authorize => transaction(state => {
      const id = `command:${peerId}:${commandId}`
      const record = state.outbox[id]
      demand(record?.recipients.includes(auth.peerId) && contentDigest(record.envelope) === commandSha256,
        'Command is not available to this peer', 'workspace_denied')
      return delivery(state, record, auth.peerId, negotiated, authorize).envelope
    }))
  }

  const getResultExport = (auth, { hello, eventId, eventSha256 }) => {
    validateContract('uuid', eventId)
    validateContract('digest', eventSha256)
    const negotiated = checkHello(hello, createHello(peerId, Date.now()), auth.peerId)
    return identities.withPeerDelivery(auth, authorize => transaction(state => {
      const record = state.outbox['event:' + peerId + ':' + eventId]
      demand(record?.envelope.type === 'completion' && contentDigest(record.envelope) === eventSha256,
        'Result unavailable', 'workspace_denied')
      return delivery(state, record, auth.peerId, negotiated, authorize).envelope
    }))
  }

  const recordParentDelivery = event => transaction(state => {
    demand(event.type === 'parent_delivery', 'Expected parent delivery')
    const recipient = event.payload.child.peerId
    eventCommand(state, event, recipient, 'inbound')
    return require('./journal').appendEvents(state, [event], [recipient], Date.now())[0]
  })

  const peerStatus = remote => {
    const progress = peerFiles(context, remote).readProgress()
    const pendingOutboxCount = transaction(state => Object.values(state.outbox).filter(item =>
      item.recipients.includes(remote) && !item.transportReceipts[remote] && !item.applicationReceipts[remote]).length)
    return { ...progress, pendingOutboxCount }
  }
  return {
    getPeerPage: (auth, request) => exchange(auth, request, false),
    acknowledgePeerPage: (auth, request) => exchange(auth, request, true),
    getCommandExport,
    getResultExport,
    recordParentDelivery,
    peerStatus,
  }
}

module.exports = { createPeerJournal, eventCommand }
