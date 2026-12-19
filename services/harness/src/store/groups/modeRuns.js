const path = require('node:path')
const paths = require('../paths')
const { readJson, writeJson } = require('../jsonFile')
const { createRunAdapter } = require('./adapter')
const { createGroupStore } = require('./index')
const { UUID, names, storagePath } = require('./layout')
const { watchRuns } = require('../../harness/lifecycleWait')

const workspacePattern = /^w_[A-Za-z0-9]{1,126}$/

// ID-only routes and coordinator watches predate workspace-scoped runs. A
// disposable locator announces activation without mirroring any run state.
const createModeRuns = ({ type, writeDir, runDir, validId, prepare, reconcile, locationDir }) => {
  const legacyFile = id => path.join(runDir(), validId(id) + '.json')
  const locations = () => storagePath(writeDir, locationDir ? locationDir() : path.join(runDir(), '..', 'locations'))
  const location = id => storagePath(writeDir, path.join(locations(), validId(id) + '.json'))
  const workspaces = () => names(storagePath(writeDir, paths.workspacesDir(writeDir))).filter(id => workspacePattern.test(id))
  const forWorkspace = createRunAdapter({
    type, writeDir, legacyDir: runDir, legacyFile, prepare,
    onGroupWrite: (locked, run, previous) => {
      if (!previous || (run.status === 'running' && previous.status !== 'running')) {
        writeJson(location(run.id), { workspaceId: run.workspaceId })
      }
      reconcile(locked, run, writeDir, { previous })
    },
  })

  const find = value => {
    const id = validId(value)
    const hint = readJson(location(id))?.workspaceId
    if (workspacePattern.test(hint)) {
      const group = forWorkspace(hint).group(id)
      const state = group.read()
      if (state) return { state, file: group.dataFile() }
    }
    const file = storagePath(writeDir, legacyFile(id))
    const old = readJson(file)
    if (old) {
      if (!workspacePattern.test(old.workspaceId) || validId(old.id) !== id) throw new Error('Invalid legacy run identity')
      const group = forWorkspace(old.workspaceId).group(id)
      const state = group.read()
      return state ? { state, file: group.dataFile() } : { state: old, file }
    }
    // Imported groups and interrupted publications may have no locator.
    for (const workspaceId of workspaces()) {
      const group = forWorkspace(workspaceId).group(id)
      const state = group.read()
      if (state) return { state, file: group.dataFile() }
    }
    return { state: null, file }
  }
  const read = id => find(id).state
  const runFile = id => find(id).file
  const write = run => forWorkspace(run.workspaceId).write(run)
  const legacyIds = () => names(storagePath(writeDir, runDir()))
    .filter(name => name.endsWith('.json') && UUID.test(name.slice(0, -5))).map(name => name.slice(0, -5))
  const groupIds = () => workspaces().flatMap(id => createGroupStore(id, writeDir).listIds(type))
  const listIds = () => {
    const ids = new Map()
    for (const id of [...legacyIds(), ...groupIds()]) ids.set(id.toLowerCase(), id)
    return [...ids.values()].sort()
  }
  const watch = options => {
    const stopGroups = watchRuns({ ...options, store: { read, listIds: groupIds, runDir: locations } })
    const stopLegacy = watchRuns({ ...options, store: { read, listIds: legacyIds, runDir } })
    return () => {
      stopLegacy()
      stopGroups()
    }
  }

  // Conversion enumerates the flat store directly, including archived runs.
  // Retain the actual filename even for mixed-case historical UUIDs.
  const legacy = {
    type, ids: legacyIds, reconcile,
    file: id => {
      validId(id)
      return storagePath(writeDir, path.join(runDir(), id + '.json'))
    },
    location,
  }
  return { forWorkspace, locateRun: find, read, write, runFile, listIds, watch, legacy }
}

module.exports = { createModeRuns }
