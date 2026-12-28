const { DEFAULTS, validateContract, canonicalJson } = require('../contracts')
const { services } = require('../runtime')
const { commandReferences } = require('../identity/access')
const { commandGrant } = require('../identity/commandGrants')
const { verifiedPage, pullCommandManifest, pullCommandChunk, finishCommandPull } = require('../http/client')
const { demand } = require('./manifest')
const transfers = require('./transfers')

const exportCommandContent = async (auth, input) => {
  demand(input && Object.keys(input).length === 4 && Object.keys(input).every(key =>
    ['hello', 'commandId', 'commandSha256', 'manifestId'].includes(key)), 'Invalid grant lookup')
  validateContract('uuid', input.manifestId)
  const { storage, identities } = services()
  const command = storage.getCommandExport(auth, input)
  const ref = commandReferences(command).find(item => item.manifestId === input.manifestId)
  demand(ref, 'Manifest is not part of this command', 'workspace_denied')
  const request = identities.commandContentExport(auth, command, ref)
  const document = await transfers.documentFor({ content: ref })
  await transfers.create(auth, { request, document })
  // No lock spans blob I/O. Recheck delivery and the exact grant before
  // returning the manifest, including on an already completed transfer.
  storage.getCommandExport(auth, input)
  identities.commandContentExport(auth, command, ref)
  return { grant: commandGrant(command, ref), document }
}

const pullReference = async (exchange, command, ref) => {
  const { handle, document } = await pullCommandManifest(exchange, command, ref)
  const { identities } = services()
  const request = identities.importCommandGrant(handle)
  const local = await transfers.create(handle, { request, document })
  const present = new Set(local.chunks.map(({ fileId, index }) => `${fileId}:${index}`))
  for (const { fileId, chunks } of document.entries) {
    for (const index of chunks.keys()) {
      if (present.has(`${fileId}:${index}`)) continue
      const bytes = await pullCommandChunk(handle, fileId, index)
      await transfers.putChunk(handle, request.id, fileId, index, bytes)
    }
  }
  // Source receipts precede each chunk response. Retrying finalize covers a
  // lost response, including the all-chunks-present and empty-file cases.
  await finishCommandPull(handle)
  await transfers.finalize(handle, request.id)
}

const pullCommandContent = async exchange => {
  const { page, trust } = verifiedPage(exchange)
  for (const { envelope } of page.items) {
    if (envelope.kind !== 'command') continue
    for (const ref of commandReferences(envelope)) {
      // A local-origin reference still needs normal admission authorization.
      // Never resolve a third peer through the sender.
      if (ref.sourcePeerId === trust.local) continue
      demand(ref.sourcePeerId === trust.peerId, 'Unexpected content origin', 'untrusted_peer')
      await pullReference(exchange, envelope, ref)
    }
  }
}

// For command handlers only. Resolve the file through the authenticated
// manifest, never through a caller-supplied blob hash or filesystem path.
const readCommandContent = async (command, { content = command.payload.input, relativePath,
  maxBytes = DEFAULTS.chunkBytes } = {}) => {
  validateContract('contentRef', content)
  demand(Number.isSafeInteger(maxBytes) && maxBytes >= 0 && maxBytes <= DEFAULTS.maxFileBytes,
    'Invalid content read limit')
  const { storage } = services()
  const transfer = storage.getCommandContent(command, content)
  const document = await transfers.documentFor(transfer)
  const entry = relativePath === undefined && document.entries.length === 1
    ? document.entries[0] : document.entries.find(item => item.relativePath === relativePath)
  demand(entry && entry.byteLength <= maxBytes, 'Missing or oversized command file')
  const bytes = await transfers.readBlob(entry.sha256, entry.byteLength)
  demand(bytes.length === entry.byteLength, 'Command file size mismatch')
  const current = storage.getCommandContent(command, transfer.content)
  demand(canonicalJson(current.request) === canonicalJson(transfer.request), 'Command transfer changed', 'id_conflict')
  return bytes
}

module.exports = { exportCommandContent, pullCommandContent, readCommandContent }
