const { createHash } = require('node:crypto')
const sessionIndex = require('../store/sessionIndex')
const sessionRecord = require('../store/sessionRecord')
const sidebarPath = require('./sidebarPath')
const { withIdleSource } = require('./idleSummarySource')
const { archivePrompts } = require('./archivePrompts')
const { archiveTarget, evaluateArchive } = require('./aiArchiveAgent')

const batches = new Map()
const concurrency = 3
const policyVersion = 2

const eligible = (session, workspaceId) => session?.workspaceId === workspaceId &&
  !session.pinned && !session.archived && ['idle', 'finished'].includes(session.status) &&
  !session.internalRole && !session.epicJob &&
  (!session.parentSessionId || session.childKind === 'fork') &&
  !(session.mode === 'token-waste' && session.sourceSessionId)

// The completion guard also covers forks, pending questions, queued inputs
// and child deliveries. Apply archive-specific scope inside its session lock.
const withCandidate = (source, callback) => withIdleSource(source.id, snapshot => {
  const current = snapshot.source
  if (!eligible(current, source.workspaceId) || current.updatedAt !== source.updatedAt) return null
  return callback(snapshot)
}, { completion: true })

const evaluateSession = async (source, target) => {
  const { id } = source
  const snapshot = withCandidate(source, current => current)
  if (!snapshot) return 'changed'
  // Saving a decision changes updatedAt. Cache only against the conversation
  // boundary and the classifier, so new turns and model changes get a new vote.
  const key = createHash('sha256').update(JSON.stringify([
    policyVersion, target, snapshot.runs, snapshot.boundary,
  ])).digest('hex')
  if (snapshot.source.aiArchiveKey === key) return 'cached'

  const conversation = await archivePrompts(id, snapshot.boundary.offset)
  if (!conversation) return 'missing'
  const current = sessionRecord.loadSession(id)
  if (!eligible(current, source.workspaceId) || current.updatedAt !== source.updatedAt) return 'changed'
  const decision = await evaluateArchive(conversation, target)
  if (typeof decision !== 'boolean') throw new Error('Missing AI archive decision')

  // Inference runs outside the locks. Recheck the exact snapshot before
  // writing only this root, leaving descendant sessions untouched.
  return withCandidate(source, latest => {
    if (latest.fingerprint !== snapshot.fingerprint || sidebarPath.forSessions([latest.source]).get(id).sidebarPath.length) {
      return 'changed'
    }
    sessionRecord.updateSession(id, {
      aiArchiveDecision: decision,
      aiArchiveKey: key,
      ...(decision && { archived: true, archivedAsEmpty: false }),
    })
    return decision ? 'archived' : 'kept'
  }) || 'changed'
}

const runBatch = async workspaceId => {
  await sessionIndex.whenReady()
  const candidates = sessionIndex.query({ workspaceId }).filter(session => eligible(session, workspaceId))
  const paths = sidebarPath.forSessions(candidates)
  const roots = candidates.filter(session => !paths.get(session.id).sidebarPath.length)
  const counts = { candidates: roots.length, archived: 0, kept: 0, failed: 0, cached: 0, missing: 0, changed: 0 }
  const target = roots.length ? archiveTarget() : null
  const pending = roots.values()
  const worker = async () => {
    for (const source of pending) {
      try {
        const outcome = await evaluateSession(source, target)
        counts[outcome] += 1
      } catch (error) {
        counts.failed += 1
        process.stderr.write(`AI archive ${source.id}: ${error.message}\n`)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, roots.length) }, worker))
  return { ...counts, skipped: counts.cached + counts.missing + counts.changed }
}

const archiveWorkspace = workspaceId => {
  if (!batches.has(workspaceId)) {
    batches.set(workspaceId, runBatch(workspaceId).finally(() => batches.delete(workspaceId)))
  }
  return batches.get(workspaceId)
}

module.exports = { archiveWorkspace }
