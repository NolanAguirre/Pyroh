const fs = require('node:fs')
const path = require('node:path')
const config = require('../config')
const fileLock = require('../store/fileLock')
const { readJson, writeJson } = require('../store/jsonFile')
const { createRunAdapter } = require('../store/groups/adapter')
const { UUID } = require('./epicPlan')

const directory = () => path.join(config.writeDir, 'epic-executions')
const preparationDirectory = () => path.join(directory(), 'preparations')
const preparationFile = (sessionId, runId) => path.join(preparationDirectory(), `${sessionId}-${runId}.json`)
const startPreparation = (sessionId, prompt, createRun) => {
  const id = /^Epic card ([0-9a-f-]+):/i.exec(prompt)?.[1]
  const epicId = id && UUID.test(id) ? id.toLowerCase() : null
  let lock
  try {
    if (epicId) {
      // Claim the card before starting the provider, so two clicks cannot
      // both edit the plan or create the same prerequisite.
      fs.mkdirSync(preparationDirectory(), { recursive: true })
      lock = fileLock.acquire(path.join(preparationDirectory(), `${epicId}.lock`))
      for (const receipt of preparations()) {
        if (receipt.state !== 'pending' || receipt.epicId !== epicId) continue
        const prior = require('../store/sessionStore').loadRun(receipt.sessionId, receipt.runId, config.writeDir)
        if (!prior?.endedAt || (prior.status === 'completed' && !prior.error && typeof prior.result === 'string' && prior.result.includes('"epic_prepared"'))) {
          throw Object.assign(new Error(`Epic preparation already pending in session ${receipt.sessionId}`), { status: 409 })
        }
      }
      const { competing } = require('./epicContinuation')
      const busy = list().find(item => item.ready.epicId === epicId && competing(item))
      if (busy) throw Object.assign(new Error(`Epic already has execution ${busy.id} (${busy.state})`), { status: 409 })
    }
    const run = createRun()
    writeJson(preparationFile(sessionId, run.id), { sessionId, runId: run.id, epicId, state: 'pending' })
    return run
  } finally { lock?.release() }
}
const preparations = () => {
  try { return fs.readdirSync(preparationDirectory()).filter(name => name.endsWith('.json')).map(name => readJson(path.join(preparationDirectory(), name))) }
  catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}
const finishPreparation = (receipt, error) => {
  if (error) writeJson(preparationFile(receipt.sessionId, receipt.runId), { ...receipt, state: 'blocked', error })
  else fs.rmSync(preparationFile(receipt.sessionId, receipt.runId), { force: true })
}
const fileFor = id => {
  if (typeof id !== 'string' || !UUID.test(id)) throw Object.assign(new Error('Invalid epic execution ID'), { status: 400 })
  return path.join(directory(), `${id}.json`)
}
const get = id => readJson(fileFor(id))
const prepare = state => ({ ...state, updatedAt: Date.now() })
const save = state => writeJson(fileFor(state.id), prepare(state))
const scoped = createRunAdapter({ type: 'epic', writeDir: config.writeDir, legacyDir: directory, legacyFile: fileFor, prepare })
const forWorkspace = workspaceId => {
  const adapter = scoped(workspaceId)
  return { ...adapter, get: adapter.read, save: adapter.write }
}
const list = () => {
  try {
    return fs.readdirSync(directory()).filter(name => UUID.test(name.slice(0, -5)) && name.endsWith('.json'))
      .map(name => get(name.slice(0, -5)))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}
// One scheduler lease fences launch decisions across epics sharing a checkout,
// including separate workspace records that resolve to the same directory.
const withLock = async callback => {
  fs.mkdirSync(directory(), { recursive: true })
  let lock
  try { lock = fileLock.acquire(path.join(directory(), 'scheduler.lock'), { nonblock: true }) }
  catch (error) {
    if (error.code === 'LOCK_BUSY') throw Object.assign(new Error('Epic scheduler is busy'), { status: 409, code: 'EPIC_SCHEDULER_BUSY' })
    throw error
  }
  try { return await callback() }
  finally { lock.release() }
}

module.exports = { forWorkspace, get, save, list, withLock, startPreparation, preparations, finishPreparation }
