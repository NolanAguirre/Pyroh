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
const MAX_INTERACTION_WORKERS = 2
const RECENT_INTERACTION_MS = 120000
const STALE_INTERACTION_REFRESH_MS = 300000
const SIDEBAR_TIMER_MS = 60 * 60 * 1000
const FIRST_INTERACTION_BUDGET_MS = 50
const urgentQueued = new Set()
const idleQueued = new Set()
let workers = 0
const dequeueInteraction = () => {
  if (urgentQueued.size) {
    const item = urgentQueued.values().next().value
    urgentQueued.delete(item)
    idleQueued.delete(item)
    return item
  }
  if (idleQueued.size) {
    const item = idleQueued.values().next().value
    idleQueued.delete(item)
    return item
  }
  return null
}

const unqueueInteraction = (item) => {
  urgentQueued.delete(item)
  idleQueued.delete(item)
  item.firstRead?.resolve()
  item.firstRead = null
}

const refreshInteractions = async () => {
  while (urgentQueued.size || idleQueued.size) {
    const item = dequeueInteraction()
    if (!item) break
    item.reading = true
    try {
      item.at = await chatInteractionStore.latest(item.id, config.writeDir)
      item.loaded = true
    } catch {
      // Keep the last known time when a log is temporarily unavailable.
      item.refreshAt = Date.now() + 2500
    } finally {
      item.reading = false
      item.firstRead?.resolve()
      item.firstRead = null
    }
  }
  workers--
}

const scheduleInteraction = (item, session, now, firstReads) => {
  if (item.updatedAt !== session.updatedAt || item.status !== session.status || item.composerStarted !== session.composerStarted) {
    item.updatedAt = session.updatedAt
    item.status = session.status
    item.composerStarted = session.composerStarted
    item.refreshAt = 0
  }
  if (!item.loaded && !session.composerStarted && session.status === 'idle' && !session.updatedAt
      && (session.totals?.tokens?.total || 0) === 0) {
    item.loaded = true
    item.refreshAt = now + 15000
    return
  }
  const active = ['running', 'awaiting_input', 'queued', 'subagent'].includes(session.status)
  const lastTouched = session.updatedAt || session.createdAt || 0
  const needsTimer = !item.at && (active || now - lastTouched < SIDEBAR_TIMER_MS)
  if (!item.reading && now >= item.refreshAt) {
    const recent = active || now - lastTouched < RECENT_INTERACTION_MS
    item.refreshAt = now + (active ? 2500 : (recent || needsTimer || !item.loaded ? 15000 : STALE_INTERACTION_REFRESH_MS))
    if (recent) {
      idleQueued.delete(item)
      urgentQueued.add(item)
    } else if (!urgentQueued.has(item)) {
      idleQueued.add(item)
    }
    if (workers < MAX_INTERACTION_WORKERS) {
      workers++
      setImmediate(refreshInteractions)
    }
  }
  // Promote recent rows even when a background warm already queued them.
  if (firstReads && needsTimer) {
    if (idleQueued.delete(item)) urgentQueued.add(item)
    if (!item.reading && !urgentQueued.has(item)) return
    item.firstRead ??= Promise.withResolvers()
    firstReads.push(item.firstRead.promise)
  }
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

const sessionSignature = session => [
  session.workspaceId || '',
  session.parentSessionId || '',
  session.childKind || '',
  session.sourceSessionId || '',
  session.mode || '',
  session.epicJob?.executionId || '',
].join('\t')

const load = (options, version, previous) => {
  const sessions = new Map()
  const workspaces = new Map()
  const times = new Map()
  const signatures = new Map()
  for (const session of sessionIndex.query(options)) {
    const { id, workspaceId } = session
    sessions.set(id, session)
    workspaces.set(workspaceId, (workspaces.get(workspaceId) || 0) + 1)
    times.set(id, previous?.times.get(id) || { id, at: null, refreshAt: 0, loaded: false })
    signatures.set(id, sessionSignature(session))
  }
  if (previous) {
    for (const [id, item] of previous.times) {
      if (!times.has(id)) unqueueInteraction(item)
    }
  }
  return {
    options,
    version,
    sessions,
    times,
    signatures,
    workspaces,
    ...(previous?.paths && {
      previousSignatures: previous.previousSignatures,
      paths: previous.paths,
      versions: previous.versions,
      refreshAt: previous.refreshAt,
    }),
  }
}

sessionIndex.onArchive(({ before, after, id, updatedAt }) => {
  for (const page of pages.values()) {
    if (page.version !== before) continue
    const { includeArchived, orderBy, limit } = page.options
    const session = page.sessions.get(id)
    if (includeArchived) {
      // A timestamp change can also bring an off-page session into view.
      if (orderBy === 'updatedAt') continue
      if (session) page.sessions.set(id, { ...session, archived: true, updatedAt })
    } else if (session) {
      // A full page needs a replacement row from the index.
      if (page.sessions.size === limit) continue
      unqueueInteraction(page.times.get(id))
      page.times.delete(id)
      page.sessions.delete(id)
      page.signatures.delete(id)
      page.paths?.delete(id)
      const remaining = page.workspaces.get(session.workspaceId) - 1
      if (remaining) page.workspaces.set(session.workspaceId, remaining)
      else {
        page.workspaces.delete(session.workspaceId)
        page.versions?.delete(session.workspaceId)
      }
    }
    page.version = after
  }
})

const list = async (options, warm = false) => {
  const key = JSON.stringify(options)
  const version = sessionIndex.version()
  let page = pages.get(key)
  if (page?.version !== version) page = load(options, version, page)
  pages.delete(key)
  pages.set(key, page)
  if (pages.size > MAX_PAGES) {
    const oldest = pages.keys().next().value
    for (const item of pages.get(oldest).times.values()) unqueueInteraction(item)
    pages.delete(oldest)
  }

  // Attached sessions can belong to other relationship databases. Group
  // state (including epic titles and vision recovery) can change without
  // touching any edges, so also bound the lifetime of the path snapshot.
  const now = Date.now()
  const versions = new Map()
  for (const id of page.workspaces.keys()) versions.set(id, groupVersion(id, now))
  if (!page.paths || now >= page.refreshAt || !page.versions || versions.size !== page.versions.size
      || [...versions].some(([id, value]) => value !== page.versions.get(id))) {
    page.paths = sidebarPath.forSessions(page.sessions.values(), { snapshotOnly: true })
    page.previousSignatures = page.signatures
    page.versions = versions
    page.refreshAt = now + GROUP_REFRESH_MS
  } else if (page.previousSignatures !== page.signatures) {
    const dirty = [...page.sessions.values()].filter(session => {
      const cached = page.paths.get(session.id)
      return !cached || cached.sidebarPartial ||
        page.previousSignatures?.get(session.id) !== page.signatures.get(session.id)
    })
    if (dirty.length || page.paths.size !== page.sessions.size) {
      const resolved = dirty.length ? sidebarPath.forSessions(dirty, { snapshotOnly: true }) : null
      const nextPaths = new Map()
      for (const id of page.sessions.keys()) {
        const entry = resolved?.get(id) || page.paths.get(id)
        if (entry) nextPaths.set(id, entry)
      }
      page.paths = nextPaths
    }
    page.previousSignatures = page.signatures
  }
  const firstReads = warm ? null : []
  for (const session of page.sessions.values()) {
    scheduleInteraction(page.times.get(session.id), session, now, firstReads)
  }
  if (warm) return
  // Give recent timers a chance to appear on first paint without waiting
  // for a long event log or the rest of the workspace to load.
  if (firstReads.length) {
    await Promise.race([
      Promise.all(firstReads),
      new Promise(resolve => setTimeout(resolve, FIRST_INTERACTION_BUDGET_MS)),
    ])
  }
  return Array.from(page.sessions.values(), session => ({
    ...session,
    ...page.paths.get(session.id),
    lastInteractionAt: page.times.get(session.id).at,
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
    try { await list(options, true) }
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
