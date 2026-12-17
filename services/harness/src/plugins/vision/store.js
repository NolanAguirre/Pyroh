const fs = require('fs')
const path = require('path')
const { readJson, writeJson, ensureDir } = require('../../store/jsonFile')
const fileLock = require('../../store/fileLock')
const { createRunAdapter } = require('../../store/groups/adapter')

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
  const runFile = (id) => path.join(runDir(), `${validId(id)}.json`)
  const forWorkspace = createRunAdapter({ type: 'vision', writeDir, legacyDir: runDir, legacyFile: runFile })
  const stopFile = (id) => path.join(runDir(), `${validId(id)}.stop`)
  const read = (id) => readJson(runFile(id), null)
  const write = (run) => writeJson(runFile(run.id), run)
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
  const listIds = () => {
    try { return fs.readdirSync(runDir()).filter(name => /^[0-9a-f-]{36}\.json$/.test(name)).map(name => name.slice(0, -5)) }
    catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
  }
  const requestStop = (id) => writeJson(stopFile(id), { at: Date.now() })
  const stopRequested = (id) => readJson(stopFile(id), null)
  const clearStop = (id) => fs.rmSync(stopFile(id), { force: true })
  const publicRun = (run) => {
    if (!run) return null
    const { owner, request, ...result } = run
    return result
  }

  return { forWorkspace, runDir, runFile, stopFile, fail, validId, read, write, withLock, withWorkspaceLock, listIds, requestStop, stopRequested, clearStop, publicRun }
}

module.exports = createVisionModeStore
