const fs = require('node:fs/promises')
const path = require('node:path')
const config = require('../config')
const paths = require('../store/paths')
const sessionIndex = require('../store/sessionIndex')
const { readJsonAsync } = require('../store/jsonFile')

// Only older sessions lack an origin. Share their immutable links across
// concurrent listings and keep prompts and full run records out of the cache.
const cached = load => {
  const entries = new Map()
  return key => {
    if (!entries.has(key)) {
      entries.set(key, load(key).catch(() => {
        entries.delete(key)
        return null
      }))
    }
    return entries.get(key)
  }
}

const read = file => readJsonAsync(file).catch(() => null)
const runIdPattern = /^[a-f0-9-]{36}$/i

const epicOrigin = cached(async id => {
  if (!runIdPattern.test(id)) return null
  const execution = await read(path.join(config.writeDir, 'epic-executions', id + '.json'))
  if (!execution) return null
  return { workspaceId: execution.workspaceId, sessionId: execution.sourceSessionId, epicTitle: execution.snapshot?.epic?.title }
})

const visionCouncils = cached(async workspaceId => {
  const links = new Map()
  for (const visionId of sessionIndex.sidebarSources(workspaceId, false)) {
    if (!runIdPattern.test(visionId)) continue
    const run = await read(path.join(config.writeDir, 'vision-mode', 'runs', visionId + '.json'))
    if (!run || run.workspaceId !== workspaceId || !Array.isArray(run.cycles)) continue
    for (const cycle of run.cycles) {
      const id = cycle?.council?.runId
      if (id) links.set(id, { visionId, sessionId: run.sourceSessionId })
    }
  }
  return links
})

const blockerCouncils = cached(async workspaceId => {
  const links = new Map()
  for (const sessionId of sessionIndex.sidebarSources(workspaceId, true)) {
    const dir = paths.runsDir(sessionId, config.writeDir)
    const names = await fs.readdir(dir).catch(() => [])
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const run = await read(path.join(dir, name))
      if (!Array.isArray(run?.epicReviews)) continue
      for (const review of run.epicReviews) {
        if (review?.councilId) links.set(review.councilId, { sessionId })
      }
    }
  }
  return links
})

const originFor = async session => {
  if (session.sidebarOrigin) return session.sidebarOrigin
  if (session.epicJob?.executionId) {
    const origin = await epicOrigin(session.epicJob.executionId)
    if (origin?.workspaceId === session.workspaceId) return origin
  }
  if (session.councilRunId && session.workspaceId && !session.visionModeRunId) {
    const lookup = session.epicBlockerCouncil ? blockerCouncils : visionCouncils
    return (await lookup(session.workspaceId))?.get(session.councilRunId)
  }
}

const sidebarPath = async session => {
  const origin = await originFor(session)
  const entries = []
  const parent = session.childKind !== 'fork' && session.parentSessionId
  const source = origin?.sessionId || (session.mode === 'token-waste' && session.sourceSessionId) || parent
  if (source && source !== session.id) entries.push({ kind: 'session', id: source })
  const visionId = session.visionModeRunId || origin?.visionId
  if (visionId) entries.push({ kind: 'vision', id: visionId })
  if (session.epicJob?.executionId) {
    entries.push({ kind: 'epic', id: session.epicJob.executionId, ...(origin?.epicTitle ? { title: origin.epicTitle } : {}) })
  }
  if (session.councilRunId) entries.push({ kind: 'council', id: session.councilRunId })
  return entries
}

module.exports = sidebarPath
