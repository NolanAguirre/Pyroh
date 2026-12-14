const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { fail, hash, scan, stable } = require('./io')

const STRIDE = 256
const integer = value => Number.isSafeInteger(value) && value >= 0
const valid = data => data && data.stride === STRIDE &&
  integer(data.observedBytes) && integer(data.completeBytes) && data.completeBytes <= data.observedBytes &&
  integer(data.completeSeq) && data.completeSeq <= data.completeBytes && integer(data.seq) &&
  data.seq === data.completeSeq + Number(data.completeBytes < data.observedBytes) &&
  integer(data.dev) && integer(data.ino) && Number.isFinite(data.mtimeMs) && Number.isFinite(data.ctimeMs) &&
  Array.isArray(data.entries) && data.entries.length === Math.ceil(data.completeSeq / STRIDE) &&
  data.entries.every((entry, index) => entry && entry.seq === index * STRIDE + 1 && integer(entry.offset) &&
    entry.offset < data.completeBytes && (index ? entry.offset > data.entries[index - 1].offset : entry.offset === 0))

const load = async file => {
  let bytes
  try { bytes = await fs.readFile(file, 'utf8') }
  catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  try {
    const { data, sha256 } = JSON.parse(bytes)
    return valid(data) && hash(JSON.stringify(data)) === sha256 ? data : null
  } catch { return null }
}

const save = async (file, data) => {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, JSON.stringify({ data, sha256: hash(JSON.stringify(data)) }), { flag: 'wx', mode: 0o600 })
    await fs.rename(temporary, file)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

const ensureIndex = async (snapshot, file) => {
  const previous = await load(file)
  const stat = snapshot.stat
  const replaced = previous && (previous.dev !== stat.dev || previous.ino !== stat.ino)
  const shortened = previous && (previous.observedBytes > stat.size || previous.entries.some(entry => entry.offset >= stat.size))
  const rewritten = previous && previous.observedBytes === stat.size &&
    (previous.mtimeMs !== stat.mtimeMs || previous.ctimeMs !== stat.ctimeMs)
  const mismatch = replaced || shortened || rewritten
  if (previous && !mismatch && previous.observedBytes === stat.size) return previous
  const data = previous && !mismatch ? previous : {
    stride: STRIDE, completeBytes: 0, completeSeq: 0, seq: 0, entries: [],
  }
  data.seq = data.completeSeq
  await scan(snapshot.handle, { start: data.completeBytes, end: stat.size, seq: data.completeSeq }, line => {
    data.seq = line.seq
    if (line.complete) {
      if ((line.seq - 1) % STRIDE === 0) data.entries.push({ seq: line.seq, offset: line.start })
      data.completeSeq = line.seq
      data.completeBytes = line.end
    }
  })
  Object.assign(data, { observedBytes: stat.size, dev: stat.dev, ino: stat.ino, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs })
  await stable(snapshot)
  await save(file, data)
  // Repair acceleration metadata but make loss/change of the source visible.
  if (mismatch) fail('transcript_checkpoint_mismatch', 'Transcript was replaced, truncated or rewritten and its index was rebuilt')
  return data
}

const anchorFor = (index, seq) => index.entries[Math.min(Math.floor((seq - 1) / STRIDE), index.entries.length - 1)] ||
  { seq: 1, offset: 0 }

module.exports = { ensureIndex, anchorFor }
