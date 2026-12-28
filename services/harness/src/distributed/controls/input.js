const { randomUUID } = require('node:crypto')
const { TextDecoder } = require('node:util')
const { DEFAULTS, canonicalJson, contractError } = require('../contracts')
const { hash, validateManifest } = require('../content/manifest')
const blobs = require('../http/blobs')
const { load } = require('../flag')

const relativePath = 'follow_up.txt'
const maxBytes = 4 * 1024 * 1024
const invalid = () => contractError('Invalid remote follow-up text', 'content_invalid')
const validate = text => {
  if (typeof text !== 'string' || !text.trim() || text.includes('\0') ||
      Buffer.byteLength(text) > maxBytes) throw invalid()
  return text
}

const prepare = async (peerId, text) => {
  const bytes = Buffer.from(validate(text))
  if (bytes.toString() !== text) throw invalid()
  const chunks = []
  let start = 0
  while (start < bytes.length) {
    chunks.push(hash(bytes.subarray(start, start + DEFAULTS.chunkBytes)))
    start += DEFAULTS.chunkBytes
  }
  const sha256 = hash(bytes)
  const document = { entries: [{ fileId: randomUUID(), relativePath, byteLength: bytes.length, sha256, chunks }] }
  const manifest = Buffer.from(canonicalJson(document))
  const ref = { manifestId: randomUUID(), sha256: hash(manifest), sourcePeerId: peerId,
    byteLength: manifest.length, visibility: 'private' }
  validateManifest(ref, document)
  await blobs.put(sha256, bytes)
  await blobs.put(ref.sha256, manifest)
  return ref
}

const read = async command => {
  const { input } = command.payload
  if (input?.visibility !== 'private' || input.sourcePeerId !== command.issuer.peerId) throw invalid()
  const bytes = await load('content').readCommandContent(command, { relativePath, maxBytes })
  try {
    return validate(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  } catch {
    throw invalid()
  }
}

module.exports = { prepare, read }
