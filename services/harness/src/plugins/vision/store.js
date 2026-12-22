const fs = require('fs')
const path = require('path')
const { readJson, writeJson, ensureDir } = require('../../store/jsonFile')
const fileLock = require('../../store/fileLock')
const { createModeRuns } = require('../../store/groups/modeRuns')
const { visionReferences } = require('../../store/groups/modeReferences')

const isActive = run => run.status === 'running' || run.status === 'awaiting_user'
const activeFirst = (a, b) => Number(isActive(b)) - Number(isActive(a)) || b.createdAt - a.createdAt

// Run records for the recursive Vision mode. The documents themselves belong
// to visionStore and are only reached through the Vision MCP or its store.
const createVisionModeStore = (writeDir) => {
  const fail = (message, status = 400) => Object.assign(new Error(message), { status })
  const runDir = () => path.join(writeDir, 'vision-mode', 'runs')
  const validId = (id) => {
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      throw fail('Vision mode run id must be a UUID')
    }
    return id.toLowerCase()
  }
  const runs = createModeRuns({ type: 'vision', writeDir, runDir, validId, reconcile: visionReferences })
  const stopFile = (id) => path.join(runDir(), `${validId(id)}.stop`)
  const withLock = (id, action) => {
    ensureDir(runDir())
    let lock
    try { lock = fileLock.acquire(path.join(runDir(), `${validId(id)}.lock`)) }
    catch (error) { throw fail(`Vision mode run is busy: ${error.message}`, 503) }
    try { return action() } finally { lock.release() }
  }
  const withWorkspaceLock = (workspaceId, action) => {
    if (typeof workspaceId !== 'string' || !/^w_[a-zA-Z0-9]+$/.test(workspaceId)) throw fail('workspaceId must be an existing workspace id')
    ensureDir(runDir())
    let lock
    try { lock = fileLock.acquire(path.join(runDir(), `${workspaceId}.lock`)) }
    catch (error) { throw fail(`Vision mode workspace is busy: ${error.message}`, 503) }
    try { return action() } finally { lock.release() }
  }
  const requestStop = (id) => writeJson(stopFile(id), { at: Date.now() })
  const stopRequested = (id) => readJson(stopFile(id), null)
  const clearStop = (id) => fs.rmSync(stopFile(id), { force: true })
  const publicRun = (run) => {
    if (!run) return null
    const { owner, request, pendingRetry, ...result } = run
    return result
  }

  return { ...runs, isActive, activeFirst, runDir, stopFile, fail, validId, withLock, withWorkspaceLock, requestStop, stopRequested, clearStop, publicRun }
}

module.exports = createVisionModeStore
