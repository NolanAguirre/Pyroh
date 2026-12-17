const path = require('path')
const config = require('../config')
const { readJson, writeJson, ensureDir } = require('./jsonFile')
const fileLock = require('./fileLock')
const { createModeRuns } = require('./groups/modeRuns')
const { councilReferences } = require('./groups/modeReferences')
const settings = require('../council/config')

const root = () => path.join(config.writeDir, 'council')
const runDir = () => path.join(root(), 'runs')
const validId = (id) => {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw settings.fail('Council run id must be a UUID')
  }
  return id.toLowerCase()
}
const prepare = run => ({ ...run, updatedAt: Date.now() })
const runs = createModeRuns({ type: 'council', writeDir: config.writeDir, runDir, validId, prepare, reconcile: councilReferences })
const withLock = (id, action) => {
  ensureDir(runDir())
  let lock
  try { lock = fileLock.acquire(path.join(runDir(), `${validId(id)}.lock`)) }
  catch (error) { throw settings.fail(`Council run is busy: ${error.message}`, 503) }
  try { return action() } finally { lock.release() }
}
const readConfig = () => readJson(path.join(root(), 'config.json'), settings.defaults())
const saveConfig = (value) => {
  const normalized = settings.normalize(value)
  ensureDir(root())
  const lock = fileLock.acquire(path.join(root(), 'config.lock'))
  try { return writeJson(path.join(root(), 'config.json'), normalized) }
  finally { lock.release() }
}
const stopFile = id => path.join(runDir(), `${validId(id)}.stop`)
const requestStop = (id) => writeJson(stopFile(id), { at: Date.now() })
const stopRequested = (id) => readJson(stopFile(id), null)
const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  return JSON.stringify(value)
}
const publicRun = (run) => {
  if (!run) return null
  const { owner, request, ...result } = run
  return result
}

module.exports = { ...runs, runDir, stopFile, validId, withLock, readConfig, saveConfig, requestStop, stopRequested, canonical, publicRun }
