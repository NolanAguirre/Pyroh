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

module.exports = { isSessionId, memoriesDir, writeMemory }
