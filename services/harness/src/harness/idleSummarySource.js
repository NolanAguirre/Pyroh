const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const config = require('../config')
const paths = require('../store/paths')
const workspaceStore = require('../store/workspaceStore')
const sessionStore = require('../store/sessionStore')
const sessionLock = require('../store/sessionLock')
const questionStore = require('../store/questionStore')
const queuedMessageStore = require('../store/queuedMessageStore')
const steerStore = require('../store/steerStore')
const { readJson } = require('../store/jsonFile')

const { createRelationshipIndex } = require('../store/groups/relationships')

const independentSource = source => {
  if (!source.workspaceId) return true
  if (source.epicBlockerCouncil) return false
  try {
    const index = createRelationshipIndex(source.workspaceId)
    return index.navigation(id => id === source.id, graph => {
      const result = graph.parents({ type: 'session', id: source.id })
      return !result.paths.some(([{ parent, entry }]) =>
        (parent.type === 'council' && ['member', 'reviewer', 'matcher'].includes(entry.role)) ||
        (parent.type === 'vision' && entry.role === 'summarizer'))
    })
  } catch { return false }
}

const eligible = source => Boolean(source && source.workspaceId !== workspaceStore.SYSTEM_WORKSPACE_ID &&
  !source.internalRole && !source.parentSessionId && !source.sourceSessionId &&
  !source.parentRunId && !source.childKind &&
  !(source.depth > 0) && !source.lineage?.length &&
  (!source.rootSessionId || source.rootSessionId === source.id) && independentSource(source))

const runMetadata = sessionId => {
  const dir = paths.runsDir(sessionId, config.writeDir)
  let names
  try { names = fs.readdirSync(dir) }
  catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
  return names.filter(name => name.endsWith('.json') && !name.startsWith('.')).sort().flatMap(name => {
    const run = readJson(path.join(dir, name))
    return run ? [{ id: run.id, startedAt: run.startedAt, endedAt: run.endedAt, status: run.status,
      lifecycleEventId: run.lifecycleEvents?.at(-1)?.eventId }] : []
  })
}

const eventSize = sessionId => {
  try { return fs.statSync(paths.eventsFile(sessionId, config.writeDir)).size }
  catch (err) {
    if (err.code === 'ENOENT') return 0
    throw err
  }
}

// Synchronous callbacks only. Match delivery's lock order and never hold a
// source lease across transcript reads or a provider run.
const withIdleSource = (sessionId, callback, { completion = false } = {}) => {
  const delegation = require('./delegation')
  let entered = false
  try {
    return delegation.withDeliveryLock(sessionId, () => {
      entered = true
      let lease
      try { lease = sessionLock.acquire(sessionId, config.writeDir, { exclusive: true }) }
      catch (err) {
        if (err.status === 409) return null
        throw err
      }
      try {
        const source = sessionStore.loadSession(sessionId, config.writeDir)
        const allowed = completion ? source && !source.internalRole : eligible(source) && !source.archived
        const statuses = completion ? ['idle', 'finished', 'stopped', 'error'] : ['idle', 'finished']
        if (!allowed || !statuses.includes(source.status) ||
          source.runAfter || source.fork?.initialMessagePending) return null
        const runs = runMetadata(sessionId)
        if (runs.some(run => !run.endedAt || run.status === 'running') ||
          queuedMessageStore.hasWork(sessionId, config.writeDir) || steerStore.hasPending(sessionId, config.writeDir) ||
          delegation.hasPendingChildren(sessionId) || delegation.childrenFor(sessionId).some(child => !child.done)) return null
        const questions = questionStore.listQuestions(sessionId, config.writeDir)
        if (!(completion && ['stopped', 'error'].includes(source.status)) &&
          questions.some(question => question.status === 'pending')) return null
        const boundary = {
          offset: eventSize(sessionId),
          runs: Object.fromEntries(runs.map(run => [run.id, { prompt: true, result: true }])),
          answers: Object.fromEntries(questions.filter(question => question.status === 'answered')
            .map(question => question.id).sort().map(id => [id, true])),
        }
        // updatedAt catches a resume that returned to idle between sweeps, even
        // before it produced transcript data. Queue sends have a separate receipt.
        const fingerprint = crypto.createHash('sha256').update(JSON.stringify({
          boundary, runs, updatedAt: source.updatedAt,
          interaction: readJson(path.join(paths.sessionDir(sessionId, config.writeDir), 'last-user-interaction.json')),
          questions: questions.map(({ id, status, answeredAt }) => ({ id, status, answeredAt }))
            .sort((a, b) => a.id.localeCompare(b.id)),
        })).digest('hex')
        return callback({ source, runs, boundary, fingerprint })
      } finally { lease.release() }
    }, { nonblock: true })
  } catch (err) {
    if (!entered && err.status === 409) return null
    throw err
  }
}

module.exports = { eligible, runMetadata, withIdleSource }
