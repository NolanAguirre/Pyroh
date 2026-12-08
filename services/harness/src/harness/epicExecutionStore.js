const fs = require('node:fs')
const path = require('node:path')
const config = require('../config')
const fileLock = require('../store/fileLock')
const { readJson, writeJson } = require('../store/jsonFile')
const { UUID } = require('./epicPlan')

const directory = () => path.join(config.writeDir, 'epic-executions')
const preparationDirectory = () => path.join(directory(), 'preparations')
const preparationFile = (sessionId, runId) => path.join(preparationDirectory(), `${sessionId}-${runId}.json`)
const registerPreparation = (sessionId, runId) => writeJson(preparationFile(sessionId, runId), { sessionId, runId, state: 'pending' })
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
const save = state => writeJson(fileFor(state.id), { ...state, updatedAt: Date.now() })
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
    if (error.code === 'LOCK_BUSY') throw Object.assign(new Error('Epic scheduler is busy'), { status: 409 })
    throw error
  }
  try { return await callback() }
  finally { lock.release() }
}

module.exports = { get, save, list, withLock, registerPreparation, preparations, finishPreparation }
