const sessionIndex = require('../store/sessionIndex')
const sessionRecord = require('../store/sessionRecord')
const sessionLock = require('../store/sessionLock')
const queuedMessages = require('../store/queuedMessageStore')
const steers = require('../store/steerStore')
const sidebarPath = require('./sidebarPath')
const { archivePrompts } = require('./archivePrompts')
const { evaluateArchive } = require('./aiArchiveAgent')

const batches = new Map()
const concurrency = 3
const busy = new Set(['running', 'awaiting_input', 'queued', 'preparing', 'subagent', 'paused'])

const eligible = (session, workspaceId) => session?.workspaceId === workspaceId &&
  !session.pinned && !session.archived && typeof session.aiArchiveDecision !== 'boolean' &&
  !busy.has(session.status) && !session.internalRole && !session.epicJob &&
  (!session.parentSessionId || session.childKind === 'fork') &&
  !(session.mode === 'token-waste' && session.sourceSessionId)

const unchanged = source => {
  const current = sessionRecord.loadSession(source.id)
  return eligible(current, source.workspaceId) && current.updatedAt === source.updatedAt &&
    !queuedMessages.hasWork(source.id) && !steers.hasPending(source.id)
}

const evaluateSession = async source => {
  const { id } = source
  if (!unchanged(source)) return 'skipped'
  const prompts = await archivePrompts(id)
  if (!prompts || !unchanged(source)) return 'skipped'
  const decision = await evaluateArchive(prompts)
  if (typeof decision !== 'boolean') throw new Error('Missing AI archive decision')

  // Never hold the user's session lock during model inference.
  let lock
  try {
    lock = sessionLock.acquire(id, undefined, { exclusive: true })
  } catch (error) {
    if (error.status === 409) return 'skipped'
    throw error
  }
  try {
    if (!unchanged(source)) return 'skipped'
    // Write only this root. The manual archive path also changes descendants.
    sessionRecord.updateSession(id, {
      aiArchiveDecision: decision,
      ...(decision && { archived: true, archivedAsEmpty: false }),
    })
    return decision ? 'archived' : 'kept'
  } finally {
    lock.release()
  }
}

const runBatch = async workspaceId => {
  await sessionIndex.whenReady()
  const candidates = sessionIndex.query({ workspaceId }).filter(session => eligible(session, workspaceId))
  const paths = sidebarPath.forSessions(candidates)
  const roots = candidates.filter(session => !paths.get(session.id).sidebarPath.length)
  const counts = { archived: 0, kept: 0, failed: 0, skipped: 0 }
  const pending = roots.values()
  const worker = async () => {
    for (const source of pending) {
      try {
        const outcome = await evaluateSession(source)
        counts[outcome] += 1
      } catch (error) {
        counts.failed += 1
        process.stderr.write(`AI archive ${source.id}: ${error.message}\n`)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, roots.length) }, worker))
  return counts
}

const archiveWorkspace = workspaceId => {
  if (!batches.has(workspaceId)) {
    batches.set(workspaceId, runBatch(workspaceId).finally(() => batches.delete(workspaceId)))
  }
  return batches.get(workspaceId)
}

module.exports = { archiveWorkspace }
