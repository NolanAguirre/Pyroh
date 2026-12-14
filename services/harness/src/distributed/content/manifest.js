const path = require('node:path')
const { createHash } = require('node:crypto')
const { DEFAULTS, validateContract, canonicalJson } = require('../contracts')

const fail = (code, message, status = 400) => {
  throw Object.assign(new Error(message), { code, status })
}
const demand = (condition, message, code = 'content_invalid') => {
  if (!condition) fail(code, message)
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const relative = value => {
  demand(typeof value === 'string' && value.length > 0 && !value.includes('\0') && !value.includes('\\') &&
    !path.posix.isAbsolute(value) && !path.win32.isAbsolute(value) && !/^[a-z]:/i.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..'), 'Expected a normalized relative file path')
  return value
}
const keys = (value, expected) => demand(value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key)), 'Invalid content fields')

// The contentRef hashes these canonical JSON bytes, not the transfer envelope.
const validateManifest = (content, document) => {
  validateContract('contentRef', content)
  keys(document, ['entries'])
  demand(Array.isArray(document.entries) && document.entries.length > 0 &&
    document.entries.length <= DEFAULTS.maxManifestEntries, 'Manifest entry limit exceeded')
  const ids = new Set()
  const paths = new Set()
  let byteLength = 0
  for (const entry of document.entries) {
    keys(entry, ['fileId', 'relativePath', 'byteLength', 'sha256', 'chunks'])
    validateContract('uuid', entry.fileId)
    validateContract('digest', entry.sha256)
    relative(entry.relativePath)
    demand(!ids.has(entry.fileId) && !paths.has(entry.relativePath), 'Duplicate manifest file')
    ids.add(entry.fileId)
    paths.add(entry.relativePath)
    demand(Number.isSafeInteger(entry.byteLength) && entry.byteLength >= 0 && entry.byteLength <= DEFAULTS.maxFileBytes,
      'File size limit exceeded')
    demand(Array.isArray(entry.chunks) && entry.chunks.length === Math.ceil(entry.byteLength / DEFAULTS.chunkBytes) &&
      entry.chunks.length <= DEFAULTS.maxChunksPerFile, 'Invalid fixed chunk layout')
    entry.chunks.forEach(digest => validateContract('digest', digest))
    if (!entry.byteLength) demand(entry.sha256 === hash(Buffer.alloc(0)), 'Empty file hash mismatch', 'hash_mismatch')
    byteLength += entry.byteLength
    demand(byteLength <= DEFAULTS.maxTransferBytes, 'Transfer size limit exceeded')
  }
  const bytes = Buffer.from(canonicalJson(document))
  demand(bytes.length <= DEFAULTS.maxManifestBytes && bytes.length === content.byteLength, 'Manifest size mismatch')
  demand(hash(bytes) === content.sha256, 'Manifest hash mismatch', 'hash_mismatch')
  return { bytes, byteLength }
}
const chunkInfo = (document, fileId, index) => {
  const entry = document.entries.find(item => item.fileId === fileId)
  demand(entry && Number.isSafeInteger(index) && index >= 0 && index < entry.chunks.length, 'Unknown manifest chunk')
  return { entry, sha256: entry.chunks[index], byteLength: Math.min(DEFAULTS.chunkBytes, entry.byteLength - index * DEFAULTS.chunkBytes) }
}

module.exports = { fail, demand, hash, relative, validateManifest, chunkInfo }
