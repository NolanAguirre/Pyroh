const fs = require('node:fs/promises')
const path = require('node:path')
const config = require('../config')
const paths = require('../store/paths')
const sessionIndex = require('../store/sessionIndex')
const { readJsonAsync } = require('../store/jsonFile')

// Share concurrent lookups and retain only stable links, never full runs.
const cached = (load, retain = () => true) => {
  const entries = new Map()
  return (id, workspaceId) => {
    const key = workspaceId ? `${workspaceId}:${id}` : id
    if (!entries.has(key)) {
      entries.set(key, load(id, workspaceId).then(value => {
        if (!retain(value)) entries.delete(key)
        return value
      }).catch(() => {
        entries.delete(key)
        return null
      }))
    }
    return entries.get(key)
  }
}

const read = file => readJsonAsync(file).catch(() => null)
const runIdPattern = /^[a-f0-9-]{36}$/i

const epicOrigin = cached(async (id, workspaceId) => {
  if (!runIdPattern.test(id)) return null
  const execution = require('./epicExecutionStore').forWorkspace(workspaceId).get(id)
  if (!execution) return null
  return { workspaceId: execution.workspaceId, sessionId: execution.sourceSessionId, epicTitle: execution.snapshot?.epic?.title }
})

const visionLinks = cached(async (visionId, workspaceId) => {
  const run = require('../store/visionModeStore').forWorkspace(workspaceId).read(visionId)
  if (!Array.isArray(run?.cycles)) return null
  const councils = new Set()
  const summaries = new Map()
  for (const cycle of run.cycles) {
    const councilId = cycle?.council?.runId
    if (!councilId) continue
    councils.add(councilId)
    if (!Array.isArray(cycle.summaries)) continue
    for (const summary of cycle.summaries) {
      if (summary?.sessionId && summary.memberId) {
        summaries.set(summary.sessionId, { councilId, memberId: summary.memberId })
      }
    }
  }
  return { workspaceId: run.workspaceId, sessionId: run.sourceSessionId, councils, summaries, endedAt: run.endedAt }
}, links => links?.endedAt)

const councilMembers = cached(async (councilId, workspaceId) => {
  const run = require('../store/councilStore').forWorkspace(workspaceId).read(councilId)
  if (!Array.isArray(run?.members)) return null
  const members = new Map()
  for (const member of run.members) {
    if (member?.id && member.sessionId) members.set(member.id, member.sessionId)
  }
  return { workspaceId: run.workspaceId, members, complete: members.size === run.members.length }
}, links => links?.complete)

const summarizerOrigin = async session => {
  const visionId = session.visionModeRunId
  if (!session.workspaceId || !runIdPattern.test(visionId)) return
  const vision = await visionLinks(visionId, session.workspaceId)
  if (vision?.workspaceId !== session.workspaceId) return
  const summary = vision.summaries.get(session.id)
  if (!summary || !runIdPattern.test(summary.councilId)) return
  const council = await councilMembers(summary.councilId, session.workspaceId)
  if (council?.workspaceId !== session.workspaceId) return
  const memberSessionId = council.members.get(summary.memberId)
  if (memberSessionId && memberSessionId !== session.id) {
    return { sessionId: vision.sessionId, visionId, councilId: summary.councilId, memberSessionId }
  }
}

const visionCouncils = cached(async workspaceId => {
  const links = new Map()
  for (const visionId of sessionIndex.sidebarSources(workspaceId, false)) {
    if (!runIdPattern.test(visionId)) continue
    const vision = await visionLinks(visionId, workspaceId)
    if (vision?.workspaceId !== workspaceId) continue
    for (const id of vision.councils) links.set(id, { visionId, sessionId: vision.sessionId })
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
    const origin = await epicOrigin(session.epicJob.executionId, session.workspaceId)
    if (origin?.workspaceId === session.workspaceId) return origin
  }
  if (session.councilRunId && session.workspaceId && !session.visionModeRunId) {
    const lookup = session.epicBlockerCouncil ? blockerCouncils : visionCouncils
    return (await lookup(session.workspaceId))?.get(session.councilRunId)
  }
}

const sidebarPath = async session => {
  const summary = session.visionModeRole === 'summarizer' && await summarizerOrigin(session)
  const origin = summary || await originFor(session)
  const entries = []
  const parent = session.childKind !== 'fork' && session.parentSessionId
  const source = origin?.sessionId || (session.mode === 'token-waste' && session.sourceSessionId) || parent
  if (source && source !== session.id) entries.push({ kind: 'session', id: source })
  const visionId = session.visionModeRunId || origin?.visionId
  if (visionId) entries.push({ kind: 'vision', id: visionId })
  if (session.epicJob?.executionId) {
    entries.push({ kind: 'epic', id: session.epicJob.executionId, ...(origin?.epicTitle ? { title: origin.epicTitle } : {}) })
  }
  const councilId = summary?.councilId || session.councilRunId
  if (councilId) entries.push({ kind: 'council', id: councilId })
  if (summary) entries.push({ kind: 'session', id: summary.memberSessionId })
  return { sidebarPath: entries, ...(summary ? { sidebarSummarizerOf: summary.memberSessionId } : {}) }
}

module.exports = sidebarPath
