const fs = require('fs/promises')
const path = require('path')
const { writeFileAtomic } = require('../../memory/src/shared/files')
const config = require('./config')
const { isSessionId } = require('./store')

const isDirectScope = ({ workspaceId, sessionId }) => isSessionId(workspaceId) && isSessionId(sessionId)

const grantPath = (scope) => {
  if (!isDirectScope(scope)) throw new Error('invalid direct memory scope')
  return path.join(config.writeDir, '.direct-grants', scope.workspaceId, scope.sessionId, 'grant.json')
}

const enableDirect = async (scope) => {
  await writeFileAtomic(grantPath(scope), { workspaceId: scope.workspaceId, sessionId: scope.sessionId })
}

const isDirectEnabled = async (scope) => {
  try {
    const grant = JSON.parse(await fs.readFile(grantPath(scope), 'utf8'))
    return grant?.workspaceId === scope.workspaceId && grant?.sessionId === scope.sessionId
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Could not read direct memory grant', err)
    return false
  }
}

module.exports = { isDirectScope, enableDirect, isDirectEnabled }
