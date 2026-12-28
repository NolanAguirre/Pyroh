const { DEFAULTS, validateContract, contentDigest } = require('../contracts')
const { demand, same, copy, page, keyOf } = require('./state')
const { appendEvents } = require('./journal')
const { fenceEnvelope } = require('./fence')

const createTransfers = ({ transaction, identities }) => {
  // Content layout and hash verification belong to card 06. These APIs persist
  // metadata only, under the same trust fence used at actual chunk boundaries.
  const create = (authorize, { auth, request, id, direction, byteLength, references = [] }) => {
    validateContract('uuid', id)
    demand(['incoming', 'outgoing'].includes(direction), 'Invalid transfer direction')
    demand(Number.isSafeInteger(byteLength) && byteLength >= 0 && byteLength <= DEFAULTS.maxTransferBytes, 'Transfer exceeds limits')
    demand(Array.isArray(references) && references.every(ref => typeof ref === 'string' && ref.length > 0), 'Invalid transfer references')
    const ticket = authorize(auth, request)
    return identities.withAuthorizedEffect(ticket.id, request, () => transaction(state => {
      const existing = state.transfers[id]
      if (existing) {
        demand(same(existing.request, request) && existing.direction === direction && existing.byteLength === byteLength,
          'Transfer identity conflict', 'id_conflict')
        return existing
      }
      const now = Date.now()
      return state.transfers[id] = { id, content: copy(request.content), request: copy(request), ticketId: ticket.id,
        direction, byteLength, references: [...new Set(references)], state: 'pending', revision: 0,
        chunks: {}, receivedBytes: 0, finalizeIntent: null, createdAt: now, updatedAt: now }
    }))
  }
  const createTransfer = input => create(identities.authorizeContent, input)
  const createPulledTransfer = input => {
    demand(input.direction === 'incoming' && input.id === input.request.content.manifestId &&
      input.request.action === 'manifest' && input.request.id === input.id, 'Invalid pulled manifest')
    return create(identities.authorizePulledContent, input)
  }
  const withTransfer = (id, change) => {
    const transfer = transaction(state => state.transfers[id] || null)
    demand(transfer, 'Unknown transfer')
    return identities.withAuthorizedEffect(transfer.ticketId, transfer.request, () => transaction(state => change(state.transfers[id])))
  }
  const recordChunk = ({ id, expectedRevision, fileId, index, sha256, byteLength }) => withTransfer(id, transfer => {
    validateContract('uuid', fileId)
    validateContract('digest', sha256)
    demand(Number.isSafeInteger(index) && index >= 0 && index < DEFAULTS.maxChunksPerFile, 'Invalid chunk index')
    demand(Number.isSafeInteger(byteLength) && byteLength > 0 && byteLength <= DEFAULTS.chunkBytes, 'Invalid chunk length')
    const key = `${fileId}:${index}`
    const chunk = { fileId, index, sha256, byteLength }
    if (transfer.chunks[key]) {
      demand(same(transfer.chunks[key], chunk), 'Chunk identity conflict', 'content_conflict')
      return transfer
    }
    demand(transfer.revision === expectedRevision && ['pending', 'receiving'].includes(transfer.state), 'Transfer revision changed', 'stale_state')
    demand(transfer.receivedBytes + byteLength <= transfer.byteLength, 'Transfer size exceeded', 'content_invalid')
    transfer.chunks[key] = chunk
    transfer.receivedBytes += byteLength
    transfer.state = 'receiving'
    transfer.updatedAt = Date.now()
    transfer.revision += 1
    return transfer
  })
  const reserveFinalize = ({ id, expectedRevision, intent }) => withTransfer(id, transfer => {
    demand(intent && typeof intent.key === 'string' && intent.key.length > 0, 'Durable materialization intent required')
    if (transfer.finalizeIntent) {
      demand(same(transfer.finalizeIntent, intent), 'Finalization identity conflict', 'content_conflict')
      return transfer
    }
    demand(transfer.revision === expectedRevision && ['pending', 'receiving'].includes(transfer.state), 'Transfer revision changed', 'stale_state')
    demand(transfer.receivedBytes === transfer.byteLength, 'Transfer is incomplete', 'content_pending')
    transfer.finalizeIntent = copy(intent)
    transfer.state = 'finalizing'
    transfer.updatedAt = Date.now()
    transfer.revision += 1
    return transfer
  })
  const completeTransfer = ({ id, expectedRevision, proof }) => withTransfer(id, transfer => {
    demand(proof && proof.manifestSha256 === transfer.content.sha256 && typeof proof.reference === 'string' && proof.reference.length > 0,
      'Verified materialization receipt required', 'content_invalid')
    if (transfer.state === 'complete') {
      demand(same(transfer.proof, proof), 'Materialization receipt changed', 'content_conflict')
      return transfer
    }
    demand(transfer.revision === expectedRevision && transfer.state === 'finalizing', 'Transfer revision changed', 'stale_state')
    transfer.state = 'complete'
    transfer.proof = copy(proof)
    transfer.updatedAt = Date.now()
    transfer.revision += 1
    return transfer
  })
  const setTransferReferences = ({ id, expectedRevision, references }) => transaction(state => {
    const transfer = state.transfers[id]
    demand(transfer && transfer.revision === expectedRevision, 'Transfer revision changed', 'stale_state')
    demand(Array.isArray(references) && references.every(ref => typeof ref === 'string' && ref.length > 0), 'Invalid transfer references')
    transfer.references = [...new Set(references)]
    transfer.revision += 1
    transfer.updatedAt = Date.now()
    return transfer
  })
  const recordResult = ({ result, event, recipients }) => transaction(state => {
    validateContract('result', result)
    demand(result.child.peerId === state.peerId, 'Only the execution owner can record a terminal result', 'wrong_owner')
    demand(event.type === 'completion' && same(event.payload, result), 'Terminal result needs its completion event')
    const existing = state.results[result.resultId]
    if (existing) {
      demand(existing.sha256 === contentDigest(result), 'Terminal result changed', 'id_conflict')
      return existing
    }
    fenceEnvelope(state, event)
    demand(!Object.values(state.results).some(item => same(item.result.child, result.child)), 'Run already has a terminal result', 'id_conflict')
    const now = Date.now()
    const aggregate = state.aggregates[keyOf(event)]
    demand(aggregate && aggregate.runId === result.child.runId, 'Completion does not match current run', 'stale_state')
    aggregate.state = result.status
    aggregate.revision += 1
    const events = appendEvents(state, [event], recipients, now)
    return state.results[result.resultId] = { result: copy(result), sha256: contentDigest(result), recordedAt: now, eventId: events[0].id }
  })
  const getResult = resultId => transaction(state => state.results[resultId] || null)
  const getDelivery = key => transaction(state => state.deliveries[key] || null)
  const getTransfer = id => transaction(state => state.transfers[id] || null)
  const listTransfers = options => transaction(state => page(Object.values(state.transfers), options))
  return { createTransfer, createPulledTransfer, recordChunk, reserveFinalize, completeTransfer, setTransferReferences, recordResult, getResult, getDelivery, getTransfer, listTransfers }
}

module.exports = { createTransfers }
