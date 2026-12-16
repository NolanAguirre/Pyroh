const { loadSession } = require('../store/sessionRecord')

const sidebarSource = (id, workspaceId, writeDir) => {
  if (id === undefined) return undefined
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id) || loadSession(id, writeDir)?.workspaceId !== workspaceId) {
    throw Object.assign(new Error('sourceSessionId must belong to the run workspace'), { status: 400 })
  }
  return id
}

module.exports = sidebarSource
