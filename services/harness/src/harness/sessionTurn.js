const path = require('node:path')
const config = require('../config')
const sessions = require('../store/sessionStore')
const locks = require('../store/sessionLock')
const paths = require('../store/paths')
const { waitForChange } = require('./lifecycleWait')
const Harness = require('./Harness')

// A terminal write and pid removal can both precede lease release. Do not
// hand a session back to its coordinator until the next turn can acquire it.
const available = (sessionId, retry) => {
  try {
    locks.acquire(sessionId, config.writeDir, { exclusive: true }).release()
    return true
  } catch (error) {
    if (error.status !== 409) throw error
    retry(Date.now() + 100)
    return false
  }
}

const observe = ({ sessionId, deadline, check, signal, stopFile }, inspect) => waitForChange({
  files: [paths.sessionFile(sessionId), paths.daemonPid(sessionId), stopFile].filter(Boolean),
  optional: [path.join(paths.sessionDir(sessionId), 'delegation')],
  directories: [paths.runsDir(sessionId)], signal,
}, async retry => {
  check()
  const pid = await Harness.daemonPidOfAsync(sessionId)
  check()
  retry(deadline)
  return inspect(pid, retry)
})

// Council and summarizer turns are bound to one exact run.
const awaitTurn = options => {
  const { sessionId, runId, label, startedAt, deadline, fail, maxAnswer } = options
  return observe(options, (pid, retry) => {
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
    if (Date.now() >= deadline) throw fail(`${label}: turn timed out`)
    if (pid) return
    if (record.status === 'completed') {
      if (!available(sessionId, retry)) return
      if (typeof record.result !== 'string' || !record.result.trim() || record.result.length > maxAnswer) {
        throw fail(`${label}: empty or oversized answer (maximum ${maxAnswer} characters)`)
      }
      return record.result
    }
    if (Date.now() >= startedAt + 10000) throw fail(`${label}: member process exited without a result`)
    retry(startedAt + 10000)
  })
}

// Writable sessions may ask questions, delegate, or continue in a later turn.
const awaitSettled = options => {
  const { sessionId, label, deadline, fail, onProgress } = options
  let lastAlive = Date.now()
  return observe(options, (pid, retry) => {
    const current = sessions.loadSession(sessionId, config.writeDir)
    const latest = sessions.listRuns(sessionId, config.writeDir).at(-1)
    if (!current || !latest) throw fail(`${label}: session or turn disappeared`)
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
      if (!require('./delegation').hasPendingChildren(sessionId)) {
        if (available(sessionId, retry)) return latest
      } else onProgress?.('waiting_children')
    } else {
      onProgress?.('running')
      if (!pid) {
        if (Date.now() >= lastAlive + 30000) throw fail(`${label}: session process exited without a result`)
        retry(lastAlive + 30000)
      }
    }
    if (Date.now() >= deadline) throw fail(`${label}: timed out`)
  })
}

module.exports = { awaitTurn, awaitSettled }
