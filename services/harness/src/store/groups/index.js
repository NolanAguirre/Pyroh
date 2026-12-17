const fs = require('node:fs')
const path = require('node:path')
const config = require('../../config')
const paths = require('../paths')
const fileLock = require('../fileLock')
const { ensureDir, readJson, writeJson } = require('../jsonFile')
const { VERSION, UUID, groupType, groupId, assertState, storagePath, names } = require('./layout')
const { createReferences, referenceEntry } = require('./references')
const { createRelationshipIndex, withRelationshipWrite } = require('./relationships')

const missing = Symbol('missing')

// The caller supplies the authorized workspace. Targets never select a workspace
// or resolve through the global session locator.
const createGroupStore = (workspaceId, writeDir = config.writeDir) => {
  const root = paths.groupsDir(workspaceId, writeDir)
  const locate = (...parts) => storagePath(writeDir, path.join(root, ...parts))
  const listTypes = () => names(locate()).map(groupType)
  const listIds = (type, onError) => names(locate(groupType(type))).filter(id => {
    if (!UUID.test(id)) return false
    try { return fs.lstatSync(locate(type, id, 'data.json'), { throwIfNoEntry: false })?.isFile() }
    catch (error) {
      if (!onError) throw error
      onError(error)
      return false
    }
  })

  const group = (type, id) => {
    const owner = { workspaceId, type: groupType(type), id: groupId(id) }
    const file = (...parts) => locate(owner.type, owner.id, ...parts)
    const dataFile = () => file('data.json')
    const read = () => {
      const record = readJson(dataFile(), missing)
      if (record === missing) return null
      if (record?.version !== VERSION || record.workspaceId !== workspaceId ||
          record.type !== owner.type || record.id !== owner.id) throw new Error('Invalid group identity or version')
      return assertState(owner, record.state)
    }

    const refs = createReferences(owner, file, (target, write) =>
      withRelationshipWrite(workspaceId, writeDir, { node: owner, target }, write))
    // Keep the lock beside the group so a directory rename cannot replace it.
    // Runtime/scheduler locks come first. Use the supplied methods synchronously
    // inside the callback to batch mutations without reacquiring the same lock.
    const withLock = action => {
      const workspace = readJson(storagePath(writeDir, paths.workspaceFile(workspaceId, writeDir)))
      if (workspace?.id !== workspaceId) throw new Error('Group workspace not found')
      ensureDir(locate(owner.type))
      const lock = fileLock.acquire(locate(owner.type, `${owner.id}.lock`))
      let held = true
      let state
      const current = () => {
        if (!held) throw new Error('Group lock released')
        if (state === undefined) state = read()
        return state
      }
      const write = next => {
        current()
        assertState(owner, next)
        writeJson(dataFile(), { version: VERSION, ...owner, state: next })
        state = next
        return state
      }
      const addReference = (target, entry) => {
        if (!current()) throw new Error('Group not found')
        return refs.addReference(target, entry)
      }
      const removeReference = (target, key) => Boolean(current()) && refs.removeReference(target, key)
      try {
        const result = action({ read: current, write, readReference: target => current() && refs.readReference(target), addReference, removeReference })
        if (result?.then) throw new Error('Group updates must be synchronous')
        return result
      } finally {
        held = false
        lock.release()
      }
    }

    return {
      dataFile, read, withLock,
      write: state => withLock(locked => locked.write(state)),
      readReference: target => read() && refs.readReference(target),
      listReferences: (type, onError) => read() ? refs.listReferences(type, onError) : [],
      addReference: (target, entry) => withLock(locked => locked.addReference(target, entry)),
      removeReference: (target, key) => withLock(locked => locked.removeReference(target, key)),
    }
  }
  return { group, listTypes, listIds, relationships: createRelationshipIndex(workspaceId, writeDir) }
}

module.exports = { VERSION, createGroupStore, createRelationshipIndex, referenceEntry }
