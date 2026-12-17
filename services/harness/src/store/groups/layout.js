const fs = require('node:fs')
const path = require('node:path')
const { validStorageName } = require('../storageFs')

const VERSION = 1
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SESSION = /^s_[A-Za-z0-9_-]{1,126}$/
const RUN = /^r_[A-Za-z0-9_-]{1,126}$/
const TYPE = /^[a-z][a-z0-9_-]{0,63}$/
const invalid = message => Object.assign(new Error(message), { status: 400 })
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value)

const groupType = type => {
  if (!matches(type, TYPE) || type === 'session' || !validStorageName(type)) throw invalid('Invalid group type')
  return type
}

const groupId = id => {
  if (!matches(id, UUID)) throw invalid('Invalid group id')
  return id.toLowerCase()
}

const targetIdentity = (workspaceId, target) => {
  if (target?.workspaceId !== undefined && target.workspaceId !== workspaceId) throw invalid('Cross-workspace reference')
  if (target?.type === 'session') {
    if (!matches(target.id, SESSION)) throw invalid('Invalid session id')
    return { type: 'session', id: target.id }
  }
  return { type: groupType(target?.type), id: groupId(target.id) }
}

const assertState = ({ workspaceId, id }, state) => {
  if (state?.workspaceId !== workspaceId || groupId(state.id) !== id) throw invalid('Group state identity mismatch')
  return state
}

// writeDir is trusted configuration. Never follow links in the stored tree.
const storagePath = (writeDir, file) => {
  const relative = path.relative(writeDir, file)
  const parts = relative.split(path.sep)
  if (path.isAbsolute(relative) || parts.includes('..')) throw invalid('Invalid group storage path')
  let current = writeDir
  for (const part of parts) {
    current = path.join(current, part)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!stat) break
    if (!stat.isDirectory() && !stat.isFile()) throw invalid('Unsafe group storage path')
  }
  return file
}

const names = dir => {
  try { return fs.readdirSync(dir).sort() }
  catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

module.exports = { VERSION, UUID, SESSION, RUN, invalid, matches, groupType, groupId, targetIdentity, assertState, storagePath, names }
