const crypto = require('crypto')
const fs = require('fs/promises')
const path = require('path')
const { httpError } = require('./errors')
const { writeFileAtomic } = require('./files')

const CHUNK_BYTES = 6000
const MAX_CHUNKS = 32
const MAX_CONCURRENT_REQUESTS = 4
const CACHE_VERSION = 1

const isVector = (vector) => Array.isArray(vector) && vector.length > 0 && vector.length <= 16384 &&
  vector.every(Number.isFinite) && vector.some((value) => value !== 0)

const normalize = (vector) => {
  if (!isVector(vector)) throw httpError(502, 'OpenAI returned an invalid embedding vector')
  const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))
  if (!Number.isFinite(magnitude) || magnitude === 0) throw httpError(502, 'Invalid embedding magnitude')
  return vector.map((value) => value / magnitude)
}

// Byte limits conservatively bound tokens, including non-English text.
// All chunks are embedded, then averaged by byte length and normalized.
const splitInput = (input) => {
  if (Buffer.byteLength(input, 'utf8') > CHUNK_BYTES * MAX_CHUNKS) {
    throw httpError(413, `Embedding content exceeds ${CHUNK_BYTES * MAX_CHUNKS} UTF-8 bytes`)
  }
  const chunks = []
  let chunk = ''
  let bytes = 0
  for (const character of input) {
    const size = Buffer.byteLength(character, 'utf8')
    if (bytes + size > CHUNK_BYTES) {
      chunks.push(chunk)
      chunk = ''
      bytes = 0
    }
    chunk += character
    bytes += size
  }
  if (chunk) chunks.push(chunk)
  if (!chunks.length) throw httpError(400, 'Embedding input is required')
  if (chunks.length > MAX_CHUNKS) throw httpError(413, `Embedding content exceeds ${MAX_CHUNKS} chunks`)
  return chunks
}

const createEmbeddings = ({ writeDir, embeddings: config }) => {
  let activeRequests = 0

  const configured = () => Boolean(config.apiKey)

  const requireConfigured = () => {
    if (!configured()) throw httpError(503, 'Semantic search requires OPENAI_API_KEY')
  }

  const describe = (memory) => {
    const input = `Title: ${memory.title}\n\nContent: ${memory.content}\n\nEvidence: ${memory.evidence || ''}`
    const hash = crypto.createHash('sha256').update(JSON.stringify([CACHE_VERSION, config.model, input])).digest('hex')
    return { input, hash, file: path.join(writeDir, '.embeddings', `${hash}.json`) }
  }

  const read = async (descriptor) => {
    let cache
    try {
      cache = JSON.parse(await fs.readFile(descriptor.file, 'utf8'))
    } catch (err) {
      if (err.code === 'ENOENT' || err instanceof SyntaxError) return null
      throw err
    }
    if (cache?.version !== CACHE_VERSION || cache.model !== config.model || cache.hash !== descriptor.hash || !isVector(cache.vector)) return null
    return normalize(cache.vector)
  }

  const embed = async (input, deadline = Infinity) => {
    requireConfigured()
    const timeoutMs = Math.min(config.timeoutMs, deadline - Date.now())
    if (timeoutMs <= 0) throw httpError(504, 'Semantic search timed out, retry to continue backfill')
    if (activeRequests >= MAX_CONCURRENT_REQUESTS) throw httpError(503, 'Embedding request capacity reached, retry later')
    const chunks = splitInput(input)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    activeRequests += 1
    try {
      const response = await fetch('https://api.openai.com/v1/embeddings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: config.model, input: chunks, encoding_format: 'float' }),
        signal: controller.signal,
      })
      if (!response.ok) {
        await response.body?.cancel()
        const status = response.status === 429 || response.status === 503 ? 503 : 502
        throw httpError(status, `OpenAI embeddings request failed (HTTP ${response.status})`)
      }
      const payload = await response.json()
      if (!Array.isArray(payload.data) || payload.data.length !== chunks.length) {
        throw httpError(502, 'OpenAI returned an invalid embeddings response')
      }
      const rows = [...payload.data].sort((a, b) => a.index - b.index)
      const vectors = rows.map((row, index) => {
        if (row.index !== index) throw httpError(502, 'OpenAI returned invalid embedding indexes')
        return normalize(row.embedding)
      })
      if (vectors.some((vector) => vector.length !== vectors[0].length)) {
        throw httpError(502, 'OpenAI returned inconsistent embedding dimensions')
      }
      const weights = chunks.map((chunk) => Buffer.byteLength(chunk, 'utf8'))
      const combined = vectors[0].map((_value, dimension) =>
        vectors.reduce((sum, vector, index) => sum + vector[dimension] * weights[index], 0))
      return normalize(combined)
    } catch (err) {
      if (controller.signal.aborted) throw httpError(504, 'OpenAI embeddings request timed out')
      if (err.httpStatus) throw err
      throw httpError(502, err instanceof SyntaxError ? 'OpenAI returned invalid embeddings JSON' : 'OpenAI embeddings request failed')
    } finally {
      clearTimeout(timer)
      activeRequests -= 1
    }
  }

  const persist = async (descriptor, deadline) => {
    const vector = await embed(descriptor.input, deadline)
    await writeFileAtomic(descriptor.file, {
      version: CACHE_VERSION,
      model: config.model,
      hash: descriptor.hash,
      vector,
      createdAt: Date.now(),
    })
    return vector
  }

  const prepare = async (memory) => {
    if (!configured()) return
    const descriptor = describe(memory)
    if (!await read(descriptor)) await persist(descriptor)
  }

  return { requireConfigured, describe, read, embed, persist, prepare }
}

module.exports = { createEmbeddings }
