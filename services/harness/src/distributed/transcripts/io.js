const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const { createHash } = require('node:crypto')

const CHUNK_BYTES = 64 * 1024

const fail = (code, message, details = {}) => {
  throw Object.assign(new Error(message), { code, ...details })
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const open = async file => {
  let handle
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await handle.stat()
    if (!stat.isFile() || !Number.isSafeInteger(stat.size)) {
      fail('transcript_invalid', 'Transcript must be a regular file with a safe byte length')
    }
    return { file, handle, stat }
  } catch (error) {
    await handle?.close()
    if (error.code === 'ENOENT') fail('transcript_gap', 'Transcript file is missing')
    throw error
  }
}

// Reads are pinned to the initial byte length. Concurrent appends belong to the
// next snapshot, but replacement, truncation and same-size rewrites are errors.
const stable = async snapshot => {
  const current = await snapshot.handle.stat()
  let named
  try { named = await fs.stat(snapshot.file) }
  catch (error) {
    if (error.code === 'ENOENT') fail('transcript_checkpoint_mismatch', 'Transcript disappeared during the read')
    throw error
  }
  const before = snapshot.stat
  if (named.dev !== before.dev || named.ino !== before.ino || current.size < before.size ||
    named.size < before.size || current.size === before.size &&
    (current.mtimeMs !== before.mtimeMs || current.ctimeMs !== before.ctimeMs)) {
    fail('transcript_checkpoint_mismatch', 'Transcript changed during the read')
  }
}

const readBytes = async (handle, start, end) => {
  const buffer = Buffer.alloc(end - start)
  let consumed = 0
  while (consumed < buffer.length) {
    const { bytesRead } = await handle.read(buffer, consumed, buffer.length - consumed, start + consumed)
    if (!bytesRead) fail('transcript_gap', 'Transcript ended before the requested byte boundary')
    consumed += bytesRead
  }
  return buffer
}

// An iterable leaves descriptor ownership with withTranscript, even if the blob
// writer fails or stops consuming early. File streams may close it on destroy.
const byteSource = snapshot => ({
  [Symbol.asyncIterator]: () => {
    let position = 0
    return {
      next: async () => {
        if (position >= snapshot.stat.size) return { done: true }
        const end = Math.min(position + CHUNK_BYTES, snapshot.stat.size)
        const value = await readBytes(snapshot.handle, position, end)
        position = end
        return { done: false, value }
      },
    }
  },
})

// Visit physical lines without buffering their content. Blank and malformed
// lines count too. A nonempty unterminated tail has a seq but is not publishable.
const scan = async (handle, { start = 0, end, seq = 0 }, visit) => {
  const buffer = Buffer.alloc(CHUNK_BYTES)
  let position = start
  let lineStart = start
  while (position < end) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, end - position), position)
    if (!bytesRead) fail('transcript_gap', 'Transcript ended while scanning lines')
    let offset = 0
    while (offset < bytesRead) {
      const newline = buffer.indexOf(10, offset)
      if (newline < 0 || newline >= bytesRead) break
      const lineEnd = position + newline + 1
      seq += 1
      if (await visit({ seq, start: lineStart, end: lineEnd, complete: true }) === false) return
      lineStart = lineEnd
      offset = newline + 1
    }
    position += bytesRead
  }
  if (lineStart < end) await visit({ seq: seq + 1, start: lineStart, end, complete: false })
}

const digest = async snapshot => {
  const hashState = createHash('sha256')
  const buffer = Buffer.alloc(CHUNK_BYTES)
  let bytes = 0
  let seq = 0
  let lastByte = null
  while (bytes < snapshot.stat.size) {
    const { bytesRead } = await snapshot.handle.read(buffer, 0, Math.min(buffer.length, snapshot.stat.size - bytes), bytes)
    if (!bytesRead) fail('transcript_gap', 'Transcript ended while computing its checkpoint')
    const chunk = buffer.subarray(0, bytesRead)
    hashState.update(chunk)
    for (const byte of chunk) if (byte === 10) seq += 1
    lastByte = chunk[chunk.length - 1]
    bytes += bytesRead
  }
  if (bytes && lastByte !== 10) seq += 1
  await stable(snapshot)
  return { seq, bytes, sha256: hashState.digest('hex') }
}

const expectCheckpoint = (actual, expected) => {
  if (expected === undefined) return
  if (!expected || !Number.isSafeInteger(expected.seq) || expected.seq < 0 ||
    !Number.isSafeInteger(expected.bytes) || expected.bytes < 0 ||
    typeof expected.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expected.sha256)) {
    fail('transcript_invalid', 'Invalid expected checkpoint')
  }
  if (actual.seq !== expected.seq || actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
    fail('transcript_checkpoint_mismatch', 'Transcript does not match the expected checkpoint', { expected, actual })
  }
}

module.exports = { fail, hash, open, stable, readBytes, byteSource, scan, digest, expectCheckpoint }
