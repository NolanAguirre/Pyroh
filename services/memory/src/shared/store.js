const crypto = require('crypto')
const fs = require('fs/promises')
const path = require('path')
const { createEmbeddings } = require('./embeddings')
const { httpError } = require('./errors')
const { writeFileAtomic } = require('./files')

const SEGMENT_ID = /^[A-Za-z0-9_-]+$/
const isSegmentId = (value) => typeof value === 'string' && SEGMENT_ID.test(value)
const genId = () => `m_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`

const requireId = (value, label) => {
  if (!isSegmentId(value)) throw httpError(400, `invalid ${label}: ${value}`)
  return value
}

const requireText = (value, label) => {
  if (typeof value !== 'string' || !value.trim()) throw httpError(400, `${label} is required`)
  return value
}

const optionalText = (value, label) => {
  if (value == null || value === '') return null
  if (typeof value !== 'string') throw httpError(400, `${label} must be a string`)
  return value
}

const publicMemory = ({ embedding, embeddings, vector, ...memory }) => memory

const createStore = (config) => {
  const embeddings = createEmbeddings(config)
  let searching = false

  const memoriesDir = (sourceSessionId, memorySessionId) => path.join(config.writeDir, sourceSessionId, memorySessionId)

  const checkDeadline = (deadline = Infinity) => {
    if (Date.now() >= deadline) throw httpError(504, 'Semantic search timed out, retry to continue backfill')
  }

  const readDirs = async (dir) => {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      return entries.filter((entry) => entry.isDirectory() && isSegmentId(entry.name)).map((entry) => entry.name).sort()
    } catch (err) {
      if (err.code === 'ENOENT') return []
      throw err
    }
  }

  const readMemoryFile = async (file) => {
    try {
      const memory = JSON.parse(await fs.readFile(file, 'utf8'))
      if (!memory || typeof memory !== 'object' || Array.isArray(memory) || !isSegmentId(memory.id) ||
          typeof memory.title !== 'string' || !memory.title.trim() ||
          typeof memory.content !== 'string' || !memory.content.trim() ||
          (memory.evidence != null && typeof memory.evidence !== 'string')) {
        throw new Error('invalid memory record')
      }
      return publicMemory(memory)
    } catch (err) {
      if (err.code === 'ENOENT') return null
      throw httpError(500, `Could not read memory ${path.basename(file)}: ${err.message}`)
    }
  }

  const locate = async ({ sourceSessionId, memorySessionId } = {}, deadline) => {
    if (memorySessionId) requireId(memorySessionId, 'memory session id')
    const sources = sourceSessionId ? [requireId(sourceSessionId, 'source session id')] : await readDirs(config.writeDir)
    const dirs = []
    for (const source of sources) {
      checkDeadline(deadline)
      const sessions = memorySessionId ? [memorySessionId] : await readDirs(path.join(config.writeDir, source))
      for (const session of sessions) dirs.push(memoriesDir(source, session))
    }
    return dirs
  }

  const listMemories = async (filter = {}, deadline) => {
    const memories = []
    for (const dir of await locate(filter, deadline)) {
      checkDeadline(deadline)
      let names
      try {
        names = await fs.readdir(dir)
      } catch (err) {
        if (err.code === 'ENOENT') continue
        throw err
      }
      for (const name of names.sort()) {
        if (name.startsWith('.') || !name.endsWith('.json')) continue
        checkDeadline(deadline)
        const memory = await readMemoryFile(path.join(dir, name))
        if (memory) memories.push(memory)
      }
    }
    return memories.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  }

  const findFile = async (id) => {
    requireId(id, 'memory id')
    for (const dir of await locate()) {
      const file = path.join(dir, `${id}.json`)
      try {
        await fs.access(file)
        return file
      } catch (err) {
        if (err.code !== 'ENOENT') throw err
      }
    }
    throw httpError(404, `memory not found: ${id}`)
  }

  const findMemory = async (id) => {
    const memory = await readMemoryFile(await findFile(id))
    if (!memory) throw httpError(404, `memory not found: ${id}`)
    return memory
  }

  // A caller-chosen id makes create safe to repeat: the second attempt is a
  // conflict, not a duplicate. Trashed memories do not hold their id.
  const createMemory = async ({ id: requested, title, content, evidence, sourceSessionId = 'manual', memorySessionId = 'manual' } = {}) => {
    requireId(sourceSessionId, 'source session id')
    requireId(memorySessionId, 'memory session id')
    const id = requested == null ? genId() : requireId(requested, 'memory id')
    if (requested != null) {
      const existing = await findFile(id).catch((err) => {
        if (err.httpStatus !== 404) throw err
        return null
      })
      if (existing) throw httpError(409, `memory already exists: ${id}`)
    }
    const memory = {
      id,
      title: requireText(title, 'title'),
      content: requireText(content, 'content'),
      evidence: optionalText(evidence, 'evidence'),
      sourceSessionId,
      memorySessionId,
      createdAt: Date.now(),
    }
    await embeddings.prepare(memory)
    await writeFileAtomic(path.join(memoriesDir(sourceSessionId, memorySessionId), `${id}.json`), memory)
    return memory
  }

  const updateMemory = async (id, patch = {}) => {
    const file = await findFile(id)
    const memory = await readMemoryFile(file)
    if (!memory) throw httpError(404, `memory not found: ${id}`)
    const next = { ...memory }
    if (patch.title !== undefined) next.title = requireText(patch.title, 'title')
    if (patch.content !== undefined) next.content = requireText(patch.content, 'content')
    if (patch.evidence !== undefined) next.evidence = optionalText(patch.evidence, 'evidence')
    next.updatedAt = Date.now()
    await embeddings.prepare(next)
    await writeFileAtomic(file, next)
    return next
  }

  // Dot directories are excluded from reads, including the vector cache and trash.
  const deleteMemory = async (id) => {
    const file = await findFile(id)
    const target = path.join(config.writeDir, '.trash', path.relative(config.writeDir, file))
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.rename(file, target)
  }

  const searchMemories = async (input = {}) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw httpError(400, 'Search body must be an object')
    const query = requireText(input.query, 'query').trim()
    if (Buffer.byteLength(query, 'utf8') > 4000) throw httpError(400, 'query must be at most 4000 UTF-8 bytes')
    const limit = input.limit === undefined ? 5 : input.limit
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw httpError(400, 'limit must be an integer from 1 to 50')
    embeddings.requireConfigured()
    if (searching) throw httpError(429, 'A semantic search is already running, retry later')
    searching = true
    const deadline = Date.now() + config.embeddings.searchTimeoutMs
    try {
      const memories = await listMemories({}, deadline)
      checkDeadline(deadline)
      if (!memories.length) return []
      const queryVector = await embeddings.embed(query, deadline)
      const scored = []
      let backfilled = 0
      for (const memory of memories) {
        checkDeadline(deadline)
        const descriptor = embeddings.describe(memory)
        let vector = await embeddings.read(descriptor)
        if (!vector || vector.length !== queryVector.length) {
          if (backfilled >= config.embeddings.backfillLimit) {
            throw httpError(503, `Semantic search backfill limit reached after ${backfilled} memories, retry to continue`)
          }
          vector = await embeddings.persist(descriptor, deadline)
          backfilled += 1
        }
        if (vector.length !== queryVector.length) throw httpError(502, 'Memory and query embedding dimensions differ')
        const similarity = vector.reduce((sum, value, index) => sum + value * queryVector[index], 0)
        scored.push({ ...memory, score: Math.max(-1, Math.min(1, similarity)) })
      }
      checkDeadline(deadline)
      return scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, limit)
    } finally {
      searching = false
    }
  }

  return { isSegmentId, genId, listMemories, findMemory, createMemory, updateMemory, deleteMemory, searchMemories }
}

module.exports = { createStore, isSegmentId, genId }
