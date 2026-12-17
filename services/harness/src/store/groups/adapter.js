const { readJson, writeJson } = require('../jsonFile')
const { createGroupStore } = require('./index')
const { UUID, groupId, assertState, storagePath, names } = require('./layout')

const missing = Symbol('missing')

// Opt in per writer. A published group always wins, including when an old file
// remains after conversion. Only an existing, unconverted run stays in place.
const createRunAdapter = ({ type, writeDir, legacyDir, legacyFile, prepare = state => state }) => workspaceId => {
  const groups = createGroupStore(workspaceId, writeDir)
  const group = id => groups.group(type, id)
  const oldFile = id => storagePath(writeDir, legacyFile(id))
  const legacy = id => {
    const state = readJson(oldFile(id), missing)
    if (state === missing) return null
    if (!state?.workspaceId || groupId(state.id) !== groupId(id)) throw new Error('Invalid legacy run identity')
    return state
  }
  const select = id => {
    const record = group(id)
    const state = record.read()
    if (state) return { state, file: record.dataFile() }
    const old = legacy(id)
    if (old?.workspaceId === workspaceId) return { state: old, file: oldFile(id) }
    // Conversion can publish and retire the old record between the two reads.
    return { state: record.read(), file: record.dataFile() }
  }
  const read = id => select(id).state
  const runFile = id => select(id).file
  const write = state => {
    const { id } = state
    const owner = { workspaceId, id: groupId(id) }
    const next = prepare(assertState(owner, state))
    return group(id).withLock(locked => {
      if (!locked.read()) {
        const old = legacy(id)
        if (old) {
          assertState(owner, old)
          return writeJson(oldFile(id), next)
        }
      }
      return locked.write(next)
    })
  }
  const listIds = () => {
    const oldIds = names(storagePath(writeDir, legacyDir())).filter(name =>
      name.endsWith('.json') && UUID.test(name.slice(0, -5))).map(name => name.slice(0, -5))
    const ids = new Set(groups.listIds(type))
    for (const id of oldIds) {
      if (!ids.has(groupId(id)) && read(id)) ids.add(id)
    }
    return [...ids].sort()
  }
  const list = () => listIds().map(read).filter(Boolean)

  return { group, read, write, runFile, listIds, list }
}

module.exports = { createRunAdapter }
