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

const observe = ({ sessionId, runId, followDelegation, deadline, check, signal, stopFile }, inspect) => waitForChange({
  // Automatic deliveries have their own run IDs. Validate the chain on disk.
  sessionId, runId: followDelegation ? undefined : runId,
  files: [paths.sessionFile(sessionId), paths.daemonPid(sessionId), stopFile].filter(Boolean),
  optional: [path.join(paths.sessionDir(sessionId), 'delegation')],
  directories: [paths.runsDir(sessionId)], signal,
}, async retry => {
  check()
  const pid = await Harness.daemonPidOfAsync(sessionId)
  check()
  if (deadline !== undefined) retry(deadline)
  return inspect(pid, retry)
})

// Only automatic child results can extend a summarizer's original turn.
// A user follow-up breaks ownership even if it later delegates work too.
const delegatedTurn = (runs, runId) => {
  const start = runs.findIndex(run => run.id === runId)
  if (start < 0) return null
  const original = runs[start]
  const continuations = runs.slice(start + 1)
  if (continuations.some(run => !run.delegationDelivery || run.mode !== original.mode)) return null
  return runs.at(-1)
}

// Council turns stay bound to one exact run or its automatic research deliveries.
const awaitTurn = options => {
  const { sessionId, runId, label, startedAt, deadline, fail, maxAnswer, followDelegation = false } = options
  const selectRecord = runs => followDelegation ? delegatedTurn(runs, runId) : runs.at(-1)
  const retryableDelivery = record => followDelegation && Boolean(record?.delegationDelivery) &&
    !record.pid && !record.providerRunId && ['interrupted', 'disconnected'].includes(record.status) &&
    require('./delegation').hasPendingChildren(sessionId)
  let kickedDelegation = false
  let deliveryDeadline = null
  const kickDelegation = () => {
    if (!options.recover || kickedDelegation) return
    kickedDelegation = true
    require('./delegation').recover({ sessionIds: [sessionId] }).catch(() => {})
  }
  return observe(options, (pid, retry) => {
    let current = sessions.loadSession(sessionId, config.writeDir)
    const runs = sessions.listRuns(sessionId, config.writeDir)
    if (!current || !runs.some(run => run.id === runId)) throw fail(`${label}: session or turn disappeared`)
    let record = selectRecord(runs)
    if (!record || (!followDelegation && record.id !== runId)) {
      throw fail(`${label}: session was changed by another turn`)
    }
    // A coordinator may disappear while a read-only daemon is still working.
    // Reconcile its receipt under the lease before allowing a replacement.
    const launchDeadline = (record.id === runId ? startedAt : record.startedAt) + 10000
    if (options.recover && !pid &&
        (record.status === 'interrupted' || (options.shutdownStop && record.status === 'cancelled') ||
          (record.status === 'running' && Date.now() >= launchDeadline))) {
      let lock
      try {
        lock = locks.acquire(sessionId, config.writeDir, { exclusive: true })
      } catch (error) {
        if (error.status !== 409) throw error
        retry(Date.now() + 100)
        return
      }
      try {
        if (record.status === 'running') sessions.recoverSession(sessionId, config.writeDir)
        current = sessions.loadSession(sessionId, config.writeDir)
        record = selectRecord(sessions.listRuns(sessionId, config.writeDir))
        if (!record || (!followDelegation && record.id !== runId)) {
          throw fail(`${label}: session was changed by another turn`)
        }
        if (!retryableDelivery(record) &&
            (record.status === 'interrupted' || (options.shutdownStop && record.status === 'cancelled'))) {
          return null
        }
      } finally { lock.release() }
    }
    if (!pid && retryableDelivery(record)) {
      deliveryDeadline ??= Date.now() + 10000
      if (Date.now() < deliveryDeadline) {
        require('./delegation').recover({ sessionIds: [sessionId] }).catch(() => {})
        retry(Math.min(deliveryDeadline, Date.now() + 250))
        return
      }
      if (options.recover && record.status === 'interrupted') return null
    } else {
      deliveryDeadline = null
    }
    if (current.status === 'awaiting_input') throw fail(`${label}: awaiting human input`)
    if (record.status !== 'running' && record.status !== 'completed') {
      throw fail(`${label}: ${record.status}: ${record.error || 'member turn failed'}`)
    }
    if (deadline !== undefined && Date.now() >= deadline &&
        !(options.recover && record.status === 'completed' && record.endedAt && record.endedAt <= deadline && !pid)) {
      throw fail(`${label}: turn timed out`)
    }
    if (followDelegation && current.status === 'subagent') {
      if (!pid) kickDelegation()
      return
    }
    const pendingChildren = followDelegation && record.status === 'completed' &&
      require('./delegation').hasPendingChildren(sessionId)
    const recovered = options.recover && record.status === 'completed' && current.status === 'paused' &&
      (record.receiptRecovered || pendingChildren)
    if (!recovered && ['stopped', 'paused', 'error', 'disconnected', 'subagent', 'queued'].includes(current.status)) {
      throw fail(`${label}: unexpected session state ${current.status}`)
    }
    if (pid) return
    if (record.status === 'completed') {
      if (!record.endedAt || (!recovered && !['idle', 'completed', 'finished'].includes(current.status))) return
      if (pendingChildren) {
        kickDelegation()
        return
      }
      if (!available(sessionId, retry)) return
      if (typeof record.result !== 'string' || !record.result.trim() || record.result.length > maxAnswer) {
        throw fail(`${label}: empty or oversized answer (maximum ${maxAnswer} characters)`)
      }
      return record.result
    }
    if (Date.now() < launchDeadline) return retry(launchDeadline)
    if (!available(sessionId, retry)) return
    const latest = sessions.loadRun(sessionId, record.id, config.writeDir)
    if (latest?.status !== 'running') return retry(Date.now())
    throw fail(`${label}: member process exited without a result`)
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

module.exports = { awaitTurn, awaitSettled, delegatedTurn }
