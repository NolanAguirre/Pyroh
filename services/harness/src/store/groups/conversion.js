const fs = require('node:fs')
const path = require('node:path')
const { setImmediate: yieldTurn } = require('node:timers/promises')
const { isDeepStrictEqual } = require('node:util')
const { writeDir } = require('../../config')
const fileLock = require('../fileLock')
const { readJson, writeJson } = require('../jsonFile')
const { syncDirectorySync } = require('../storageFs')
const { createGroupStore } = require('./index')
const { assertState, groupId, storagePath, UUID, matches } = require('./layout')
const { publish } = require('./conversionStage')

const active = (type, state) => {
  if (type !== 'epic') return state.status === 'running'
  if (!matches(state.ready?.epicId, UUID) || !state.jobs) throw new Error('Invalid Epic execution')
  return ['staged', 'running'].includes(state.state) ||
    Object.values(state.jobs).some(job => ['launching', 'running'].includes(job.state))
}

const convert = (store, id, result) => {
  const source = store.file(id)
  // A concurrent pass may have retired this candidate between enumeration
  // and acquisition of the conversion lease.
  const missing = Symbol('retired')
  const initial = readJson(source, missing)
  if (initial === missing) return null
  const owner = { type: store.type, id: groupId(id), workspaceId: initial?.workspaceId }
  const groups = createGroupStore(owner.workspaceId, writeDir)
  assertState(owner, initial)
  result.workspaceId = owner.workspaceId
  const group = groups.group(owner.type, owner.id)
  if (active(owner.type, initial)) return 'deferred'

  // All three adapters select the write destination under this same lock.
  // Re-read after acquiring it, including for paused runs that can resume.
  return group.withLock(locked => {
    const state = assertState(owner, readJson(source))
    if (active(owner.type, state)) return 'deferred'
    const location = store.location(id)
    const hint = readJson(location)
    if (hint && hint.workspaceId !== owner.workspaceId) throw new Error('Conflicting workspace locator')
    const receipt = publish({ owner, group, locked, state, source, writeDir, reconcile: store.reconcile })
    result.references = receipt.references
    result.gaps = receipt.gaps.length
    if (!hint) writeJson(location, { workspaceId: owner.workspaceId })
    if (!isDeepStrictEqual(readJson(source), state)) throw new Error('Legacy run changed before retirement')
    fs.unlinkSync(source)
    syncDirectorySync(path.dirname(source))
    return 'converted'
  })
}

const convertGroups = async (stopped = () => false) => {
  const report = { converted: [], deferred: [], failed: [], indexes: [] }
  const stores = [
    require('../councilStore').legacy,
    require('../visionModeStore').legacy,
    require('../../harness/epicExecutionStore').legacy,
  ]
  const workspaces = new Set()
  let lock
  try {
    for (const store of stores) {
      // Only top-level UUID.json files qualify. Epic preparation receipts,
      // question links and locators have their own directories.
      let ids
      try { ids = store.ids() }
      catch (error) {
        report.failed.push({ type: store.type, error: error.message })
        continue
      }
      for (const id of ids) {
        await yieldTurn()
        if (stopped()) return report
        const result = { type: store.type, id }
        try {
          lock ??= fileLock.acquire(storagePath(writeDir, path.join(writeDir, '.group-conversion.lock')), { nonblock: true })
          const status = convert(store, id, result)
          if (!status) continue
          report[status].push(result)
          if (status === 'converted') workspaces.add(result.workspaceId)
        } catch (error) {
          if (error.code === 'LOCK_BUSY' || error.code === 'LOCK_TIMEOUT') {
            report.deferred.push({ ...result, reason: error.code })
            if (!lock) return report
          } else {
            report.failed.push({ ...result, error: error.message })
          }
        }
      }
    }
    for (const workspaceId of workspaces) {
      await yieldTurn()
      if (stopped()) break
      report.indexes.push(createGroupStore(workspaceId, writeDir).relationships.reconcile())
    }
    if (!stopped()) report.sessions = await require('./sessionCleanup').cleanupSessions(writeDir, stopped)
  } finally { lock?.release() }
  return report
}

// The remaining legacy files are the retry queue. Stop polling once active
// writers have drained. Failed records can be retried on restart or via CLI.
const startConversion = () => {
  let stopped = false
  let timer
  const run = async () => {
    try {
      const { converted, deferred, failed, indexes, sessions } = await convertGroups(() => stopped)
      if (stopped) return
      const partial = indexes.filter(index => index.partial)
      if (converted.length || failed.length || deferred.length || partial.length) {
        process.stderr.write(`Group conversion ${JSON.stringify({ converted: converted.length, deferred, failed, partial, sessions })}\n`)
      }
      if (deferred.length || sessions?.busy) timer = setTimeout(run, 60000).unref()
    } catch (error) {
      process.stderr.write(`Group conversion failed: ${error.message}\n`)
    }
  }
  timer = setTimeout(run, 0).unref()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

module.exports = { convertGroups, startConversion }
