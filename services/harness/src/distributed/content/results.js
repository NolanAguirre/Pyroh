const { DEFAULTS, canonicalJson, contentDigest } = require('../contracts')
const { grantFor } = require('../identity/resultGrants')
const { demand } = require('./manifest')
const transfers = require('./transfers')
const { services } = require('../runtime')

const reference = event => 'completion:' + contentDigest(event)

const exportResultContent = async (auth, input) => {
  demand(input && Object.keys(input).length === 3 &&
    ['hello', 'eventId', 'eventSha256'].every(key => Object.hasOwn(input, key)), 'Invalid result lookup')
  const { storage, identities } = services()
  const event = storage.getResultExport(auth, input)
  const { content, parent } = event.payload
  const request = { id: content.manifestId, action: 'manifest', content, targetAlias: event.target.workspaceAlias,
    workspaceId: event.target.workspaceId, remoteWorkspaceId: parent.workspaceId }
  identities.authorizeContent(auth, request)
  const document = await transfers.documentFor(request)
  await transfers.create(auth, { request, document })
  const response = { event, grant: grantFor(event), document }
  if (!event.syncBoundary) {
    const [file] = document.entries
    demand(document.entries.length === 1 && file.relativePath === 'result.json' &&
      file.byteLength <= DEFAULTS.maxEnvelopeBytes, 'Invalid inline result')
    const bytes = await transfers.getChunk(auth, request.id, file.fileId, 0)
    response.inline = JSON.parse(bytes.toString('utf8'))
    demand(Buffer.byteLength(canonicalJson(response)) <= DEFAULTS.maxEnvelopeBytes, 'Oversized inline result')
  }
  storage.getResultExport(auth, input)
  identities.authorizeContent(auth, request)
  return response
}

const pullResultContent = async event => {
  const { identities, storage } = services()
  const { handle, document, inline, fetch } = await require('../http/client').pullResultManifest(event)
  const request = identities.importResultGrant(handle)
  const { id, content } = request
  const layout = event.syncBoundary ? ['events.jsonl', 'result.json', 'metadata.json'] : ['result.json']
  demand(document.entries.length === layout.length &&
    document.entries.every((entry, index) => entry.relativePath === layout[index]), 'Invalid result files')
  const local = await transfers.create(handle, { request, document })
  // Persist the event-specific grant binding before recording any chunks.
  // A transfer for another purpose is never sufficient proof on restart.
  const transfer = storage.getTransfer(id)
  const binding = reference(event)
  demand(!transfer.references.some(item => item.startsWith('completion:') && item !== binding),
    'Manifest belongs to another completion', 'id_conflict')
  if (!transfer.references.includes(binding)) {
    storage.setTransferReferences({ id, expectedRevision: transfer.revision, references: [...transfer.references, binding] })
  }
  const present = new Set(local.chunks.map(item => item.fileId + ':' + item.index))
  const base = '/api/peer/content/' + id
  for (const { fileId, chunks } of document.entries) {
    for (const index of chunks.keys()) {
      if (present.has(fileId + ':' + index)) continue
      const bytes = inline ? Buffer.from(canonicalJson(inline)) :
        (await fetch({ path: base + '/chunks/' + fileId + '/' + index }, DEFAULTS.chunkBytes)).body
      await transfers.putChunk(handle, id, fileId, index, bytes)
    }
  }
  const { json } = await fetch({ method: 'POST', path: base + '/finalize', json: {} })
  demand(json?.id === id && json.state === 'complete' && json.proof?.manifestSha256 === content.sha256,
    'Incomplete source transfer', 'content_pending')
  await transfers.finalize(handle, id)
}

// A restart after finalize can use the durable transfer, but still requires
// the admitted event, the original ticket and current private read policy.
const withResultContent = (event, consume) => {
  const { storage, identities } = services()
  const { content } = event.payload
  const transfer = storage.getTransfer(content.manifestId)
  demand(transfer?.state === 'complete' && transfer.direction === 'incoming' &&
    transfer.references.includes(reference(event)) &&
    transfer.proof?.manifestSha256 === content.sha256 && transfer.references.includes('peer:' + event.owner.peerId) &&
    canonicalJson(transfer.content) === canonicalJson(content), 'Missing result transfer', 'content_pending')
  identities.reauthorize(transfer.ticketId, transfer.request)
  return identities.withResultRead(event, transfer.request, () => consume(transfer))
}

module.exports = { exportResultContent, pullResultContent, withResultContent }
