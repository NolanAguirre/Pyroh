const config = require('../config')
const sessions = require('../store/sessionStore')
const Harness = require('./Harness')

const sleep = (milliseconds) => new Promise(resolve => setTimeout(resolve, milliseconds))

// Waits for one exact turn of a coordinator-owned session and returns its
// answer. Any other turn, human prompt, or delegation in that session fails.
const awaitTurn = async ({ sessionId, runId, label, startedAt, deadline, check, fail, maxAnswer }) => {
  while (true) {
    check()
    const current = sessions.loadSession(sessionId, config.writeDir)
    const record = sessions.loadRun(sessionId, runId, config.writeDir)
    if (!current || !record) throw fail(`${label}: session or turn disappeared`)
    if (sessions.listRuns(sessionId, config.writeDir).at(-1)?.id !== runId) {
      throw fail(`${label}: session was changed by another turn`)
    }
    if (current.status === 'awaiting_input') throw fail(`${label}: awaiting human input`)
    if (record.status !== 'running' && record.status !== 'completed') {
      throw fail(`${label}: ${record.status}: ${record.error || 'member turn failed'}`)
    }
    if (['stopped', 'paused', 'error', 'disconnected', 'subagent', 'queued'].includes(current.status)) {
      throw fail(`${label}: unexpected session state ${current.status}`)
    }
    const pid = await Harness.daemonPidOfAsync(sessionId)
    check()
    if (Date.now() >= deadline) throw fail(`${label}: turn timed out`)
    if (record.status === 'completed' && !pid) {
      if (typeof record.result !== 'string' || !record.result.trim() || record.result.length > maxAnswer) {
        throw fail(`${label}: empty or oversized answer (maximum ${maxAnswer} characters)`)
      }
      return record.result
    }
    if (!pid && record.status === 'running' && Date.now() - startedAt > 10000) {
      throw fail(`${label}: member process exited without a result`)
    }
    await sleep(500)
  }
}

// Waits until a writable work session has nothing left to do. Unlike awaitTurn
// this tolerates questions to the user, delegated children, and later turns in
// the same session. It returns the last finished turn.
const awaitSettled = async ({ sessionId, label, deadline, check, fail, onProgress }) => {
  let lastAlive = Date.now()
  while (true) {
    check()
    const current = sessions.loadSession(sessionId, config.writeDir)
    const latest = sessions.listRuns(sessionId, config.writeDir).at(-1)
    if (!current || !latest) throw fail(`${label}: session or turn disappeared`)
    const pid = await Harness.daemonPidOfAsync(sessionId)
    check()
    if (pid) lastAlive = Date.now()
    if (current.status === 'awaiting_input') {
      lastAlive = Date.now()
      onProgress?.('awaiting_input')
    } else if (current.status === 'subagent') {
      lastAlive = Date.now()
      onProgress?.('waiting_children')
    } else if (!pid && ['stopped', 'paused', 'error', 'disconnected'].includes(current.status)) {
      throw fail(`${label}: session ${current.status}${latest.error ? `: ${latest.error}` : ''}`)
    } else if (!pid && latest.endedAt && ['idle', 'completed', 'finished'].includes(current.status)) {
      if (latest.status !== 'completed') throw fail(`${label}: ${latest.status}: ${latest.error || 'turn failed'}`)
      if (!require('./delegation').hasPendingChildren(sessionId)) return latest
      onProgress?.('waiting_children')
    } else {
      onProgress?.('running')
      if (!pid && Date.now() - lastAlive > 30000) throw fail(`${label}: session process exited without a result`)
    }
    if (Date.now() >= deadline) throw fail(`${label}: timed out`)
    await sleep(1000)
  }
}

module.exports = { awaitTurn, awaitSettled }
