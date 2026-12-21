const fs = require('node:fs')
const path = require('node:path')
const config = require('../config')
const store = require('../store/workspaceStore')

const validId = id => typeof id === 'string' && id.length <= 128 &&
  require('./operationValidation').workspaceIdPattern.test(id) &&
  ![store.SYSTEM_WORKSPACE_ID, store.KANBAN_WORKSPACE_ID].includes(id)

// Never pass an unchecked plan value to a storage path or accept a cwd from a card.
const resolve = workspaceId => {
  const workspace = validId(workspaceId) && store.loadWorkspace(workspaceId, config.writeDir)
  if (workspace && workspace.id === workspaceId && !workspace.deleted && !workspace.builtin &&
      typeof workspace.cwd === 'string' && path.isAbsolute(workspace.cwd)) {
    try {
      const cwd = fs.realpathSync(workspace.cwd)
      fs.accessSync(cwd, fs.constants.X_OK)
      if (fs.statSync(cwd).isDirectory()) return { workspaceId, cwd }
    } catch {
      // A removed directory or broken symlink is no longer a launch target.
    }
  }
  throw Object.assign(new Error(`Epic workspace not found or unavailable: ${workspaceId}`), { status: 409 })
}

module.exports = { validId, resolve }
