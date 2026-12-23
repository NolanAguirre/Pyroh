const config = require('../config')
const sessionIndex = require('../store/sessionIndex')
const chatInteractionStore = require('../store/chatInteractionStore')
const { createRelationshipIndex, writeStamp } = require('../store/groups/relationships')
const sidebarPath = require('./sidebarPath')

const MAX_PAGES = 128
const GROUP_REFRESH_MS = 15000
const GROUP_STAT_TTL_MS = 1500
const pages = new Map()
const groupVersions = new Map()

// Poll active chats more often. A send or event may also arrive without a
// session write, so even quiet chats periodically revisit their checkpoints.
const queued = new Set()
let workers = 0
const refreshInteractions = async () => {
  while (queued.size) {
    const item = queued.values().next().value
    queued.delete(item)
    item.reading = true
    try {
      item.at = await chatInteractionStore.latest(item.id, config.writeDir)
    } catch {
      // Keep the last known time when a log is temporarily unavailable.
      item.refreshAt = Date.now() + 2500
    } finally {
      item.reading = false
    }
  }
  workers--
}

const interaction = (item, session, now) => {
  if (item.updatedAt !== session.updatedAt || item.status !== session.status) {
    item.updatedAt = session.updatedAt
    item.status = session.status
    item.refreshAt = 0
  }
  if (!item.reading && now >= item.refreshAt) {
    const active = ['running', 'awaiting_input', 'queued'].includes(session.status)
    item.refreshAt = now + (active ? 2500 : 15000)
    queued.add(item)
    if (workers < 8) {
      workers++
      setImmediate(refreshInteractions)
    }
  }
  return item.at
}

const groupVersion = (workspaceId, now) => {
  const stamp = writeStamp(workspaceId)
  const cached = groupVersions.get(workspaceId)
  if (cached && cached.stamp === stamp && now < cached.expiresAt) return cached.value
  let value = null
  try { value = createRelationshipIndex(workspaceId).version() }
  catch { value = null }
  groupVersions.set(workspaceId, { value, stamp, expiresAt: now + GROUP_STAT_TTL_MS })
  return value
}

const lineageSignature = sessions => sessions.map(session => [
  session.id,
  session.workspaceId || '',
  session.parentSessionId || '',
  session.childKind || '',
  session.sourceSessionId || '',
  session.mode || '',
  session.epicJob?.executionId || '',
].join('\t')).join('\n')

const load = (options, version, previous) => {
  const sessions = sessionIndex.query(options)
  const times = new Map()
  for (const { id } of sessions) {
    times.set(id, previous?.times.get(id) || { id, at: null, refreshAt: 0 })
  }
  if (previous) {
    for (const [id, item] of previous.times) {
      if (!times.has(id)) queued.delete(item)
    }
  }
  const workspaces = [...new Set(sessions.map(session => session.workspaceId))]
  const signature = lineageSignature(sessions)
  const keepPaths = previous && previous.paths && previous.signature === signature
  return {
    version,
    sessions,
    times,
    workspaces,
    signature,
    ...(keepPaths && {
      paths: previous.paths,
      versions: previous.versions,
      refreshAt: previous.refreshAt,
    }),
  }
}

const list = options => {
  const key = JSON.stringify(options)
  const version = sessionIndex.version()
  let page = pages.get(key)
  if (page?.version !== version) page = load(options, version, page)
  pages.delete(key)
  pages.set(key, page)
  if (pages.size > MAX_PAGES) {
    const oldest = pages.keys().next().value
    for (const item of pages.get(oldest).times.values()) queued.delete(item)
    pages.delete(oldest)
  }

  // Attached sessions can belong to other relationship databases. Group
  // state (including epic titles and vision recovery) can change without
  // touching any edges, so also bound the lifetime of the path snapshot.
  const now = Date.now()
  const versions = page.workspaces.map(workspaceId => groupVersion(workspaceId, now))
  if (!page.paths || now >= page.refreshAt || !page.versions || versions.length !== page.versions.length
      || versions.some((value, i) => value !== page.versions[i])) {
    page.paths = sidebarPath.forSessions(page.sessions, { snapshotOnly: true })
    page.versions = versions
    page.refreshAt = now + GROUP_REFRESH_MS
  }
  return page.sessions.map(session => ({
    ...session,
    ...page.paths.get(session.id),
    lastInteractionAt: interaction(page.times.get(session.id), session, now),
  }))
}

const warmQueue = new Set()
let warming = false

const drainWarmQueue = async () => {
  await sessionIndex.whenReady()
  const next = warmQueue.values().next().value
  if (!next) {
    warming = false
    return
  }
  warmQueue.delete(next)
  const options = {
    workspaceId: next,
    includeArchived: false,
    includeAttached: true,
    active: undefined,
    orderBy: 'createdAt',
    order: 'desc',
    limit: undefined,
    fields: 'sidebar',
  }
  const key = JSON.stringify(options)
  if (!pages.has(key)) {
    try { list(options) }
    catch { /* Ignore background warm errors for deleted or transient workspaces. */ }
  }
  if (warmQueue.size) {
    setImmediate(drainWarmQueue)
  } else {
    warming = false
  }
}

const warmWorkspaces = (workspaceIds = []) => {
  for (const workspaceId of workspaceIds) {
    if (!workspaceId || warmQueue.size >= MAX_PAGES) continue
    const options = {
      workspaceId,
      includeArchived: false,
      includeAttached: true,
      active: undefined,
      orderBy: 'createdAt',
      order: 'desc',
      limit: undefined,
      fields: 'sidebar',
    }
    if (!pages.has(JSON.stringify(options))) warmQueue.add(workspaceId)
  }
  if (warmQueue.size && !warming) {
    warming = true
    setImmediate(drainWarmQueue)
  }
}

module.exports = Object.assign(list, { warmWorkspaces })
