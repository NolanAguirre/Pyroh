import { useCallback, useDeferredValue, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import api from './api'
import { splitId, tagId } from './common/serviceRoutes'

const withScopedPaths = session => {
  if (!session.sidebarPaths) return session
  const { machine } = splitId(session.workspaceId)
  if (!machine) return session
  const sidebarPaths = session.sidebarPaths.map(path => path.map(entry =>
    entry.kind === 'session' ? { ...entry, id: tagId(entry.id, machine) } : entry))
  return { ...session, sidebarPaths }
}

const samePathEntry = (a, b) => {
  if (a === b) return true
  if (!a || !b) return false
  return a.kind === b.kind
    && a.id === b.id
    && a.role === b.role
    && a.memberId === b.memberId
    && a.cycle === b.cycle
    && a.attempt === b.attempt
    && a.prior === b.prior
    && a.title === b.title
    && a.createdAt === b.createdAt
    && a.resume?.token === b.resume?.token
    && a.resume?.step === b.resume?.step
    && a.resume?.workspaceId === b.resume?.workspaceId
}

const samePath = (a, b) => {
  if (a === b) return true
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  let index = 0
  while (index < a.length) {
    if (!samePathEntry(a[index], b[index])) return false
    index += 1
  }
  return true
}

const samePaths = (a, b) => {
  if (a === b) return true
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  let index = 0
  while (index < a.length) {
    if (!samePath(a[index], b[index])) return false
    index += 1
  }
  return true
}

const sameSessionRow = (a, b) => a.updatedAt === b.updatedAt
  && a.sidebarOnly === b.sidebarOnly
  && a.workspaceId === b.workspaceId
  && a.createdAt === b.createdAt
  && a.provider === b.provider
  && a.model === b.model
  && a.epicJob?.preparationSessionId === b.epicJob?.preparationSessionId
  && a.epicJob?.executionWorkspaceId === b.epicJob?.executionWorkspaceId
  && a.epicJob?.epicTitle === b.epicJob?.epicTitle
  && a.parentWorkspaceId === b.parentWorkspaceId
  && a.parentSessionName === b.parentSessionName
  && a.lastInteractionAt === b.lastInteractionAt
  && a.status === b.status
  && a.name === b.name
  && a.queuedPreview === b.queuedPreview
  && a.composerStarted === b.composerStarted
  && a.totals?.tokens?.total === b.totals?.tokens?.total
  && a.totals?.durationMs === b.totals?.durationMs
  && a.mode === b.mode
  && a.childKind === b.childKind
  && a.parentSessionId === b.parentSessionId
  && a.sourceSessionId === b.sourceSessionId
  && a.sidebarSummarizerOf === b.sidebarSummarizerOf
  && a.sidebarPartial === b.sidebarPartial
  && Boolean(a.pinned) === Boolean(b.pinned)
  && Boolean(a.archived) === Boolean(b.archived)
  && samePath(a.sidebarPath, b.sidebarPath)
  && samePaths(a.sidebarPaths, b.sidebarPaths)

const reconcile = (previous, list) => {
  const byId = new Map(previous.map(item => [item.id, item]))
  const next = list.map(row => {
    const old = byId.get(row.id)
    // A cold sidebar response can arrive before the interaction log is ready.
    const item = withScopedPaths(!row.lastInteractionAt && old?.lastInteractionAt
      ? { ...row, lastInteractionAt: old.lastInteractionAt }
      : row)
    return old && sameSessionRow(old, item) ? old : item
  })
  return previous.length === next.length && next.every((item, index) => item === previous[index])
    ? previous : next
}

// WorkspaceApp remounts on machine changes. Keep recent lists in memory and
// persist compact sidebar snapshots for reloads.
const LIST_LIMIT = 128
const PERSIST_LIMIT = 24
const PERSIST_ROW_CAP = 800
const STORAGE_PREFIX = 'harness.cache.sidebar.v1:'
const STORAGE_INDEX_KEY = 'harness.cache.sidebar.index.v1'

const lists = new Map()
const listeners = new Set()
const archives = new Map()
const empty = []
let activeListKey = null
let activeRequests = 0

const readPersistedRows = (key) => {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${key}`)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

const persistRows = (key, rows) => {
  if (!key || !Array.isArray(rows) || rows.length > PERSIST_ROW_CAP) return
  try {
    const compact = rows.map(({ sidebarPaths, ...row }) => row)
    localStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(compact))
    const savedIndex = JSON.parse(localStorage.getItem(STORAGE_INDEX_KEY) || '[]')
    const keys = Array.isArray(savedIndex) ? savedIndex.filter(item => typeof item === 'string' && item !== key) : []
    keys.push(key)
    while (keys.length > PERSIST_LIMIT) {
      const evicted = keys.shift()
      localStorage.removeItem(`${STORAGE_PREFIX}${evicted}`)
    }
    localStorage.setItem(STORAGE_INDEX_KEY, JSON.stringify(keys))
  } catch {
    // Ignore storage quota errors; in-memory cache still holds the list.
  }
}

const ensureEntry = (key, workspaceId, includeArchived) => {
  if (!key) return null
  let entry = lists.get(key)
  if (!entry) {
    entry = { workspaceId, includeArchived }
    lists.set(key, entry)
    if (lists.size > LIST_LIMIT) {
      const oldestKey = lists.keys().next().value
      const oldest = lists.get(oldestKey)
      oldest?.controller?.abort()
      lists.delete(oldestKey)
    }
  }
  return entry
}

const subscribe = listener => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const notify = () => listeners.forEach(listener => listener())

const scheduleIdle = (callback) => {
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(callback, { timeout: 250 })
    return () => window.cancelIdleCallback(id)
  }
  const id = window.setTimeout(callback, 40)
  return () => window.clearTimeout(id)
}

const prefetchQueue = []
const queuedPrefetches = new Set()
let prefetchRunning = false
let cancelScheduledPrefetch = null

const runNextPrefetch = () => {
  cancelScheduledPrefetch = null
  if (prefetchRunning) return
  if (activeRequests > 0) {
    cancelScheduledPrefetch = scheduleIdle(runNextPrefetch)
    return
  }
  while (prefetchQueue.length) {
    const workspaceId = prefetchQueue.shift()
    queuedPrefetches.delete(workspaceId)
    const key = `${workspaceId}:false`
    const existing = lists.get(key)
    if (existing?.snapshot?.response || existing?.request || archives.has(workspaceId)) continue
    prefetchRunning = true
    refresh(key, workspaceId, false, { prefetch: true }).finally(() => {
      prefetchRunning = false
      if (prefetchQueue.length && !cancelScheduledPrefetch) {
        cancelScheduledPrefetch = scheduleIdle(runNextPrefetch)
      }
    })
    return
  }
}

export const prefetchWorkspaces = (workspaceIds = [], currentWorkspaceId = null) => {
  const { machine: currentMachine } = splitId(currentWorkspaceId)
  for (const workspaceId of workspaceIds) {
    if (!workspaceId || workspaceId === currentWorkspaceId || queuedPrefetches.has(workspaceId)) continue
    if (splitId(workspaceId).machine !== currentMachine) continue
    const key = `${workspaceId}:false`
    const existing = lists.get(key)
    if (existing?.snapshot?.response || existing?.request) continue
    queuedPrefetches.add(workspaceId)
    prefetchQueue.push(workspaceId)
  }
  if (prefetchQueue.length && !prefetchRunning && !cancelScheduledPrefetch) {
    cancelScheduledPrefetch = scheduleIdle(runNextPrefetch)
  }
}

const refresh = (key, workspaceId, includeArchived, { prefetch = false } = {}) => {
  if (!workspaceId || archives.has(workspaceId)) return Promise.resolve()
  const entry = ensureEntry(key, workspaceId, includeArchived)
  lists.delete(key)
  lists.set(key, entry)
  if (lists.size > LIST_LIMIT) {
    const oldestKey = lists.keys().next().value
    lists.get(oldestKey)?.controller?.abort()
    lists.delete(oldestKey)
  }
  if (entry.request) {
    if (!prefetch) entry.prefetch = false
    return entry.request
  }

  const controller = new AbortController()
  if (!prefetch) activeRequests += 1
  const trackedActive = !prefetch
  const request = api.listSessions(workspaceId, includeArchived, {
    includeAttached: true,
    fields: 'sidebar',
    signal: controller.signal,
  })
    .then(({ sessions }) => {
      if (entry.request !== request) return
      const previous = entry.snapshot?.rows || empty
      const rows = reconcile(previous, sessions)
      entry.snapshot = { ...entry.snapshot, rows, response: {}, failed: false }
      if (rows !== previous || !previous.length) {
        scheduleIdle(() => {
          if (lists.get(key)?.snapshot?.rows === rows) persistRows(key, rows)
        })
      }
    })
    .catch((err) => {
      if (entry.request !== request) return
      if (controller.signal.aborted || err?.name === 'AbortError') return
      entry.snapshot = { ...entry.snapshot, failed: true }
    })
    .finally(() => {
      if (trackedActive) activeRequests = Math.max(0, activeRequests - 1)
      if (entry.request !== request) return
      const aborted = controller.signal.aborted
      entry.request = null
      entry.controller = null
      entry.prefetch = false
      if (!aborted && lists.get(key) === entry && (!prefetch || key === activeListKey)) notify()
    })
  entry.request = request
  entry.controller = controller
  entry.prefetch = prefetch
  return request
}

// Attached sessions can occur in several lists. Patch those copies together.
// An outstanding read may have captured the old value, even on a cold load.
export const updateSessionLists = (workspaceId, update) => {
  if (workspaceId) ensureEntry(`${workspaceId}:false`, workspaceId, false)
  const { machine } = splitId(workspaceId)
  for (const [key, entry] of lists.entries()) {
    if (splitId(entry.workspaceId).machine !== machine) continue
    const previous = entry.snapshot?.rows || empty
    const rows = update(previous, entry.workspaceId, entry.includeArchived)
    if (rows === previous && !entry.request) continue
    const reload = entry.request ? {} : entry.snapshot?.reload
    entry.controller?.abort()
    entry.request = null
    entry.controller = null
    entry.snapshot = { ...entry.snapshot, rows, reload }
    persistRows(key, rows)
  }
  notify()
}

export const setPendingArchive = (workspaceId, change) => {
  if (change) {
    archives.set(workspaceId, change)
    for (const entry of lists.values()) {
      if (entry.workspaceId === workspaceId) {
        entry.controller?.abort()
        entry.request = null
        entry.controller = null
      }
    }
  } else {
    archives.delete(workspaceId)
  }
  notify()
}

const useSessionList = (workspaceId, includeArchived) => {
  const key = workspaceId && `${workspaceId}:${includeArchived}`
  const snapshot = useSyncExternalStore(subscribe, () => (key ? lists.get(key)?.snapshot : undefined))
  const archiveChange = useSyncExternalStore(subscribe, () => archives.get(workspaceId))
  const visit = useMemo(() => ({ key, initial: lists.get(key)?.snapshot }), [key])
  const [paintedVisit, setPaintedVisit] = useState(null)
  const loadSessions = useCallback(() => refresh(key, workspaceId, includeArchived),
    [key, workspaceId, includeArchived])

  useEffect(() => {
    const previousKey = activeListKey
    activeListKey = key
    if (previousKey && previousKey !== key) {
      const previous = lists.get(previousKey)
      if (previous?.request && !previous.prefetch) {
        previous.controller?.abort()
        previous.request = null
        previous.controller = null
      }
    }
    loadSessions()
  }, [key, loadSessions, archiveChange, snapshot?.reload])

  // Fetch immediately, but let the workspace and loading bar paint before
  // reading storage or mounting a cached tree, even on a quick return visit.
  useEffect(() => {
    if (!visit.key) return
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        const entry = lists.get(visit.key)
        if (entry && !entry.snapshot?.rows) {
          const rows = readPersistedRows(visit.key)
          if (rows) {
            entry.snapshot = { ...entry.snapshot, rows }
            notify()
          }
        }
        setPaintedVisit(visit)
      })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [visit])

  // Keep the first tree render interruptible even when the request finishes
  // after the first paint. Never display rows from a previous visit.
  const visibleVisit = useDeferredValue(paintedVisit === visit && snapshot ? visit : null)
  const visible = visibleVisit === visit ? snapshot : undefined
  // Only a fresh response can validate the selected session.
  const ready = Boolean(visible?.response && visible.response !== visit.initial?.response)
  return {
    sessions: visible?.rows || empty,
    sessionsReadyFor: ready ? workspaceId : null,
    sessionsFailed: Boolean(visible?.failed && visible !== visit.initial),
    archiveChange,
    loadSessions,
  }
}

export default useSessionList
