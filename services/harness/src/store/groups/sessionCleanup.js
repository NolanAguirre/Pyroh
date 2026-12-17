const fs = require('node:fs')
const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const { setImmediate: yieldTurn } = require('node:timers/promises')
const paths = require('../paths')
const sessionLock = require('../sessionLock')
const sessionIndex = require('../sessionIndex')
const { readJson, writeJson } = require('../jsonFile')
const { createGroupStore } = require('./index')
const { matches, SESSION, UUID, storagePath } = require('./layout')

const fields = ['councilRunId', 'visionModeRunId', 'visionModeRole', 'sidebarOrigin']
const has = (group, target, role) => group.readReference(target)?.entries.some(entry =>
  entry.role === role && entry.kind !== 'prior' &&
  (role === 'source' ? entry.kind === 'navigation' : ['reservation', 'contribution'].includes(entry.kind)))

// Check the authoritative files, including the precise origin association.
// An incomplete conversion or an unfamiliar shape keeps the original fields.
const preserved = (groups, session) => {
  const target = { type: 'session', id: session.id }
  const { councilRunId, visionModeRunId, visionModeRole, sidebarOrigin: origin, epicJob } = session
  const owners = []
  if (councilRunId != null) {
    const council = groups.group('council', councilRunId)
    if (!has(council, target, 'member')) return false
    owners.push(council)
  }
  if (visionModeRunId != null || visionModeRole != null) {
    if (!['summarizer', 'implementer'].includes(visionModeRole)) return false
    const vision = groups.group('vision', visionModeRunId)
    if (!has(vision, target, visionModeRole)) return false
    owners.push(vision)
  }
  if (origin != null) {
    if (typeof origin !== 'object' || Array.isArray(origin) ||
        Object.keys(origin).some(key => !['sessionId', 'visionId', 'epicTitle'].includes(key))) return false
    if (origin.visionId != null) {
      if (!matches(councilRunId, UUID)) return false
      const vision = groups.group('vision', origin.visionId)
      if (!has(vision, { type: 'council', id: councilRunId }, 'council')) return false
      owners.push(vision)
    }
    if (epicJob) {
      const epic = groups.group('epic', epicJob.executionId)
      if (!epic.readReference(target)?.entries.some(entry => entry.role === 'worker' &&
          entry.kind !== 'prior' && entry.executionId === epicJob.executionId &&
          entry.ticketId === epicJob.ticketId && entry.attempt === epicJob.attempt)) return false
      if (origin.epicTitle != null && epic.read()?.snapshot?.epic?.title !== origin.epicTitle) return false
      if (origin.sessionId != null && !has(epic, { type: 'session', id: origin.sessionId }, 'preparation')) return false
      owners.push(epic)
    } else {
      if (origin.epicTitle != null) return false
      if (origin.sessionId != null && !owners.some(group =>
        has(group, { type: 'session', id: origin.sessionId }, 'source'))) return false
    }
  }
  return owners.length > 0
}

const retire = ({ id, workspaceId }, writeDir) => {
  if (!matches(id, SESSION) || !workspaceId) return 'retained'
  const groups = createGroupStore(workspaceId, writeDir)
  const file = storagePath(writeDir, path.join(paths.sessionsDir(workspaceId, writeDir), id, 'session.json'))
  const record = readJson(file)
  if (record?.id !== id || record.workspaceId !== workspaceId || !fields.some(key => Object.hasOwn(record, key)) ||
      !preserved(groups, record) || paths.sessionFile(id, writeDir) !== file) return 'retained'
  const lease = sessionLock.acquire(id, writeDir, { exclusive: true })
  try {
    if (paths.sessionFile(id, writeDir) !== file || !isDeepStrictEqual(record, readJson(file))) return 'busy'
    // Keep timestamps, native lineage, authorization flags and arbitrary
    // session content unchanged. This is not a session lifecycle transition.
    for (const key of fields) delete record[key]
    writeJson(file, record)
    sessionIndex.upsert(record, fs.statSync(file).mtimeMs, writeDir)
    return 'retired'
  } finally { lease.release() }
}

const cleanupSessions = async (writeDir, stopped) => {
  const counts = { retired: 0, retained: 0, busy: 0, failed: 0 }
  await sessionIndex.whenReady()
  for (const candidate of sessionIndex.membershipCandidates()) {
    await yieldTurn()
    if (stopped()) break
    try { counts[retire(candidate, writeDir)]++ }
    catch (error) {
      if (error.status === 409) counts.busy++
      else counts.failed++
    }
  }
  return counts
}

module.exports = { cleanupSessions }
