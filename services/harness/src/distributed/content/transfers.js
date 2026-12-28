const { createHash } = require('node:crypto')
const { DEFAULTS, validateContract } = require('../contracts')
const { services } = require('../runtime')
const blobs = require('../http/blobs')
const { fail, demand, hash, validateManifest, chunkInfo } = require('./manifest')

const actionId = (id, action) => {
  const digest = hash(`${id}:${action}`).split('')
  digest[12] = '4'
  digest[16] = '8'
  const value = digest.join('').slice(0, 32)
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}
const authorize = (auth, request, action) => {
  const scoped = { ...request, id: action === 'manifest' ? request.id : actionId(request.id, action), action }
  const { identities } = services()
  if (require('../http/client').isContentPull(auth)) return identities.authorizePulledContent(auth, scoped)
  return identities.authorizeContent(auth, scoped)
}
const readBlob = async (sha256, maximum) => {
  const stream = await blobs.openRegular(sha256)
  const parts = []
  let size = 0
  for await (const part of stream) {
    size += part.length
    demand(size <= maximum, 'Blob exceeds expected size')
    parts.push(part)
  }
  const bytes = Buffer.concat(parts)
  demand(hash(bytes) === sha256, 'Blob hash mismatch', 'hash_mismatch')
  return bytes
}
const lookup = (auth, id, action) => {
  validateContract('uuid', id)
  const transfer = services().storage.getTransfer(id)
  if (!transfer) fail('content_missing', 'Unknown transfer', 404)
  demand(transfer.references.includes(`peer:${auth?.peerId}`), 'Transfer belongs to another peer', 'workspace_denied')
  authorize(auth, transfer.request, action)
  return transfer
}
const documentFor = async transfer => {
  const bytes = await readBlob(transfer.content.sha256, DEFAULTS.maxManifestBytes)
  const document = JSON.parse(bytes.toString('utf8'))
  validateManifest(transfer.content, document)
  return document
}
const view = transfer => ({ id: transfer.id, state: transfer.state, revision: transfer.revision,
  receivedBytes: transfer.receivedBytes, byteLength: transfer.byteLength,
  // Presence only keeps even the maximum file/chunk count below the existing
  // HTTP response cap. Hashes and sizes are fixed by the authenticated manifest.
  chunks: Object.values(transfer.chunks).map(({ fileId, index }) => ({ fileId, index })), proof: transfer.proof || null })

const create = async (auth, { request, document }) => {
  demand(request?.action === 'manifest', 'Manifest authorization required')
  authorize(auth, request, 'manifest')
  const { bytes, byteLength } = validateManifest(request.content, document)
  const { storage, peerId } = services()
  const previous = storage.getTransfer(request.id)
  if (previous) lookup(auth, request.id, 'manifest')
  await blobs.put(request.content.sha256, bytes)
  // Storage performs its own identity-before-storage fence after the async write.
  const createTransfer = require('../http/client').isContentPull(auth) ? storage.createPulledTransfer : storage.createTransfer
  const transfer = createTransfer({ auth, request, id: request.id,
    direction: request.content.sourcePeerId === peerId ? 'outgoing' : 'incoming', byteLength,
    references: [`peer:${auth.peerId}`] })
  demand(transfer.references.includes(`peer:${auth.peerId}`), 'Transfer belongs to another peer', 'workspace_denied')
  return view(transfer)
}
const readManifest = async (auth, id) => {
  const transfer = lookup(auth, id, 'manifest')
  const document = await documentFor(transfer)
  lookup(auth, id, 'manifest')
  return { content: transfer.content, document }
}
const status = (auth, id) => view(lookup(auth, id, 'status'))

const putChunk = async (auth, id, fileId, index, bytes) => {
  const transfer = lookup(auth, id, 'chunk')
  const document = await documentFor(transfer)
  const chunk = chunkInfo(document, fileId, index)
  demand(transfer.direction === 'incoming', 'Cannot write an outgoing transfer')
  demand(Buffer.isBuffer(bytes) && bytes.length === chunk.byteLength, 'Chunk size mismatch')
  demand(hash(bytes) === chunk.sha256, 'Chunk hash mismatch', 'hash_mismatch')
  await blobs.put(chunk.sha256, bytes)
  const current = lookup(auth, id, 'chunk')
  return view(services().storage.recordChunk({ id, expectedRevision: current.revision, fileId, index,
    sha256: chunk.sha256, byteLength: chunk.byteLength }))
}
const getChunk = async (auth, id, fileId, index) => {
  const transfer = lookup(auth, id, 'read')
  const document = await documentFor(transfer)
  const chunk = chunkInfo(document, fileId, index)
  demand(transfer.direction === 'outgoing', 'Cannot export received content')
  // Source files are pre-existing blobs explicitly selected by the manifest.
  // No route accepts a source filesystem path or scans a working directory.
  const start = index * DEFAULTS.chunkBytes
  const stream = await blobs.openRegular(chunk.entry.sha256,
    { start, end: start + chunk.byteLength - 1, byteLength: chunk.entry.byteLength })
  const parts = []
  let size = 0
  for await (const part of stream) {
    size += part.length
    demand(size <= chunk.byteLength, 'Source chunk size mismatch')
    parts.push(part)
  }
  // Check the selected fixed chunk here and the complete source at finalize.
  // Range reads avoid rescanning a multi-gigabyte file for every chunk.
  const bytes = Buffer.concat(parts)
  demand(bytes.length === chunk.byteLength && hash(bytes) === chunk.sha256, 'Source chunk hash mismatch', 'hash_mismatch')
  const current = lookup(auth, id, 'read')
  services().storage.recordChunk({ id, expectedRevision: current.revision, fileId, index,
    sha256: chunk.sha256, byteLength: chunk.byteLength })
  return bytes
}

const finalize = async (auth, id) => {
  const transfer = lookup(auth, id, 'finalize')
  const document = await documentFor(transfer)
  const current = lookup(auth, id, 'finalize')
  if (current.state === 'complete') return view(current)
  for (const entry of document.entries) {
    entry.chunks.forEach((sha256, index) => {
      const recorded = current.chunks[`${entry.fileId}:${index}`]
      demand(recorded?.sha256 === sha256 && recorded.byteLength === chunkInfo(document, entry.fileId, index).byteLength,
        'Transfer is incomplete', 'content_pending')
    })
  }
  services().storage.reserveFinalize({ id, expectedRevision: current.revision,
    intent: { key: `content:${id}:${transfer.content.sha256}` } })
  // Full files are published to the private blob store only after full hashing.
  // No workspace paths are written by finalize, including multi-file failures.
  for (const entry of document.entries) {
    if (transfer.direction === 'outgoing') {
      const stream = await blobs.openRegular(entry.sha256)
      let size = 0
      const digest = createHash('sha256')
      for await (const bytes of stream) {
        size += bytes.length
        demand(size <= entry.byteLength, 'Source file size mismatch')
        digest.update(bytes)
      }
      demand(size === entry.byteLength && digest.digest('hex') === entry.sha256, 'File hash mismatch', 'hash_mismatch')
    } else {
      let index = 0
      const content = { [Symbol.asyncIterator]: () => ({ next: async () => {
        if (index === entry.chunks.length) return { done: true }
        lookup(auth, id, 'finalize')
        const chunk = chunkInfo(document, entry.fileId, index++)
        const bytes = await readBlob(chunk.sha256, chunk.byteLength)
        demand(bytes.length === chunk.byteLength, 'Stored chunk size mismatch')
        return { done: false, value: bytes }
      } }) }
      await blobs.put(entry.sha256, content)
    }
  }
  const ready = lookup(auth, id, 'finalize')
  return view(services().storage.completeTransfer({ id, expectedRevision: ready.revision,
    proof: { manifestSha256: transfer.content.sha256, reference: `blob:${transfer.content.sha256}` } }))
}

module.exports = { create, readManifest, status, putChunk, getChunk, finalize, readBlob, documentFor, actionId }
