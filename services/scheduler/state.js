import { readFileSync, renameSync, writeFileSync } from 'node:fs'

const stateFile = '.harness-data/scheduler.json'

export const readState = () => {
  try {
    const state = JSON.parse(readFileSync(stateFile, 'utf8'))
    if (!state.jobs || !Number.isFinite(Date.parse(state.checkedAt))) throw new Error('Invalid scheduler state')
    return state
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return { checkedAt: null, jobs: {} }
  }
}

// The supervised consumer holds the writer lock. Readers see only complete snapshots.
export const saveState = state => {
  const temp = `${stateFile}.tmp`
  writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flush: true })
  renameSync(temp, stateFile)
}
