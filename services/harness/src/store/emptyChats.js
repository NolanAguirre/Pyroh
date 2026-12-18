const fs = require('fs')
const path = require('path')
const { setImmediate } = require('timers/promises')
const paths = require('./paths')
const sessionIndex = require('./sessionIndex')
const sessionLock = require('./sessionLock')
const sessionRecord = require('./sessionRecord')

const FIVE_MINUTES = 5 * 60 * 1000

const eligible = (session, cutoff) =>
  session?.status === 'idle' && !session.archived && !session.pinned && !session.name &&
  !session.parentSessionId && !session.internalRole && !session.epicJob && !session.sourceSessionId &&
  !session.providerAgentId && !session.runAfter && !session.composerStarted &&
  session.createdAt > 0 && session.createdAt <= cutoff &&
  session.totals?.tokens?.total === 0 && Object.values(session.totals.tokens).every(count => count === 0)

// A failed first send can leave a run without usage. Merely listing a chat
// creates a chat-interaction.json checkpoint, so ignore that file.
const hasActivity = (id, writeDir) => {
  const entries = new Set(fs.readdirSync(paths.sessionDir(id, writeDir)))
  if (['last-user-interaction.json', 'queued-messages.json', 'submissions.json', 'events.jsonl',
    'images', 'steer', 'usage', 'delegation'].some(name => entries.has(name))) return true
  return entries.has('runs') && fs.readdirSync(paths.runsDir(id, writeDir)).length > 0
}

const archiveEmptyChats = async writeDir => {
  const cutoff = Date.now() - FIVE_MINUTES
  for (const session of sessionIndex.query({ statuses: ['idle'] })) {
    if (!eligible(session, cutoff)) continue
    await setImmediate()
    const { id } = session
    let lock
    try {
      if (hasActivity(id, writeDir)) continue
      lock = sessionLock.acquire(id, writeDir, { exclusive: true })
      if (!eligible(sessionRecord.loadSession(id, writeDir), cutoff) || hasActivity(id, writeDir)) continue
      // Archive only this record, never cascade cleanup to other sessions.
      sessionRecord.updateSession(id, { archived: true, archivedAsEmpty: true }, writeDir)
    } catch (err) {
      if (err.status !== 409) process.stderr.write(`archive empty chat ${id}: ${err.message}\n`)
    } finally {
      lock?.release()
    }
  }
}

module.exports = { archiveEmptyChats, FIVE_MINUTES }
