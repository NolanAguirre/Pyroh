const fs = require('fs/promises')
const path = require('path')
const config = require('./config')
const { createStore, isSegmentId } = require('../../memory/src/shared/store')
const { httpError } = require('../../memory/src/shared/errors')

const store = createStore(config)
const isSessionId = isSegmentId

const memoriesDir = (sourceSessionId, memorySessionId, writeDir = config.writeDir) =>
  path.join(writeDir, sourceSessionId, memorySessionId)

const writeMemory = async (input) => {
  if (!isSessionId(input.sourceSessionId)) throw httpError(400, `invalid source session id: ${input.sourceSessionId}`)
  if (!isSessionId(input.memorySessionId)) throw httpError(400, `invalid memory session id: ${input.memorySessionId}`)
  const memory = await store.createMemory(input)
  return { id: memory.id, path: path.join(memoriesDir(memory.sourceSessionId, memory.memorySessionId), `${memory.id}.json`) }
}

// Direct saves use the same session for source and memory. Never search other sessions by ID.
const directDirectory = async (sessionId, trash = false) => {
  let dir = config.writeDir
  const segments = trash ? ['.trash', sessionId, sessionId] : [sessionId, sessionId]
  for (const segment of segments) {
    dir = path.join(dir, segment)
    if (trash) {
      try {
        await fs.mkdir(dir, { mode: 0o700 })
      } catch (err) {
        if (err.code !== 'EEXIST') throw err
      }
    }
    if (!(await fs.lstat(dir)).isDirectory()) throw new Error('unsafe memory directory')
  }
  return dir
}

const fileInfo = async (file) => {
  try {
    return await fs.lstat(file)
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

const deleteMemory = async ({ sessionId, id }) => {
  if (!isSessionId(sessionId)) throw httpError(400, 'invalid session id')
  if (!isSegmentId(id)) throw httpError(400, 'invalid memory id')
  const absent = { id, deleted: false, reason: 'not found in this session' }
  const name = `${id}.json`
  let file
  let stat
  try {
    file = path.join(await directDirectory(sessionId), name)
    stat = await fs.lstat(file)
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('unsafe memory file')
    const memory = JSON.parse(await fs.readFile(file, 'utf8'))
    if (memory?.id !== id || memory.sourceSessionId !== sessionId || memory.memorySessionId !== sessionId ||
        typeof memory.title !== 'string' || !memory.title.trim() ||
        typeof memory.content !== 'string' || !memory.content.trim()) {
      throw new Error('memory record does not match the requested ID and session')
    }
  } catch (err) {
    if (err.code === 'ENOENT') return absent
    if (err instanceof SyntaxError) throw new Error('invalid memory record')
    throw err
  }

  const target = path.join(await directDirectory(sessionId, true), name)
  const existing = await fileInfo(target)
  const current = await fileInfo(file)
  if (!current) return absent
  if (existing) throw new Error('a file already exists at the trash destination')
  if (current.dev !== stat.dev || current.ino !== stat.ino || current.ctimeMs !== stat.ctimeMs) {
    throw new Error('memory changed during deletion')
  }
  try {
    await fs.rename(file, target)
    return { id, deleted: true }
  } catch (err) {
    if (err.code === 'ENOENT') return absent
    throw err
  }
}

module.exports = { isSessionId, memoriesDir, writeMemory, deleteMemory }
