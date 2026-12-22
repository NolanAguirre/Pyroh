import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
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
  && a.composerStarted === b.composerStarted
  && a.totals?.tokens?.total === b.totals?.tokens?.total
  && a.totals?.durationMs === b.totals?.durationMs
  && a.mode === b.mode
  && a.childKind === b.childKind
  && a.parentSessionId === b.parentSessionId
  && a.sourceSessionId === b.sourceSessionId
  && a.sidebarSummarizerOf === b.sidebarSummarizerOf
  && a.sidebarPartial === b.sidebarPartial
  && JSON.stringify(a.sidebarPaths) === JSON.stringify(b.sidebarPaths)
  && JSON.stringify(a.sidebarPath) === JSON.stringify(b.sidebarPath)
  && Boolean(a.pinned) === Boolean(b.pinned)
  && Boolean(a.archived) === Boolean(b.archived)

const reconcile = (previous, list) => {
  const byId = new Map(previous.map(item => [item.id, item]))
  const next = list.map(row => {
    const item = withScopedPaths(row)
    const old = byId.get(item.id)
    return old && sameSessionRow(old, item) ? old : item
  })
  return previous.length === next.length && next.every((item, index) => item === previous[index])
    ? previous : next
}

// WorkspaceApp remounts on machine changes. Keep only recent lists, including
// their pending reads, keyed by the complete UI workspace ID and archive mode.
const LIST_LIMIT = 8
const lists = new Map()
const listeners = new Set()
const archives = new Map()
const empty = []

const subscribe = listener => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const notify = () => listeners.forEach(listener => listener())

const refresh = (key, workspaceId, includeArchived) => {
  if (!workspaceId || archives.has(workspaceId)) return
  const entry = lists.get(key) || { workspaceId, includeArchived }
  lists.delete(key)
  lists.set(key, entry)
  if (lists.size > LIST_LIMIT) lists.delete(lists.keys().next().value)
  if (entry.request) return entry.request

  const request = api.listSessions(workspaceId, includeArchived, { includeAttached: true, fields: 'sidebar' })
    .then(({ sessions }) => {
      if (entry.request !== request) return
      const rows = reconcile(entry.snapshot?.rows || empty, sessions)
      entry.snapshot = { ...entry.snapshot, rows, response: {}, failed: false }
    })
    .catch(() => {
      if (entry.request !== request) return
      entry.snapshot = { ...entry.snapshot, failed: true }
    })
    .finally(() => {
      if (entry.request !== request) return
      entry.request = null
      if (lists.get(key) === entry) notify()
    })
  entry.request = request
  return request
}

// Attached sessions can occur in several lists. Patch those copies together.
// An outstanding read may have captured the old value, even on a cold load.
export const updateSessionLists = (workspaceId, update) => {
  const { machine } = splitId(workspaceId)
  for (const entry of lists.values()) {
    if (splitId(entry.workspaceId).machine !== machine) continue
    const previous = entry.snapshot?.rows || empty
    const rows = update(previous, entry.workspaceId, entry.includeArchived)
    if (rows === previous && !entry.request) continue
    const reload = entry.request ? {} : entry.snapshot?.reload
    entry.request = null
    entry.snapshot = { ...entry.snapshot, rows, reload }
  }
  notify()
}

export const setPendingArchive = (workspaceId, change) => {
  if (change) {
    archives.set(workspaceId, change)
    for (const entry of lists.values()) {
      if (entry.workspaceId === workspaceId) entry.request = null
    }
  } else {
    archives.delete(workspaceId)
  }
  notify()
}

const useSessionList = (workspaceId, includeArchived) => {
  const key = workspaceId && `${workspaceId}:${includeArchived}`
  const snapshot = useSyncExternalStore(subscribe, () => lists.get(key)?.snapshot)
  const archiveChange = useSyncExternalStore(subscribe, () => archives.get(workspaceId))
  // A cached response can paint the sidebar but cannot decide the selection.
  const initialResponse = useMemo(() => lists.get(key)?.snapshot?.response, [key])
  const ready = Boolean(snapshot?.response && snapshot.response !== initialResponse)
  const loadSessions = useCallback(() => refresh(key, workspaceId, includeArchived),
    [key, workspaceId, includeArchived])

  useEffect(() => {
    loadSessions()
  }, [loadSessions, archiveChange, snapshot?.reload])

  return {
    sessions: snapshot?.rows || empty,
    sessionsReadyFor: ready ? workspaceId : null,
    sessionsFailed: Boolean(snapshot?.failed),
    archiveChange,
    loadSessions,
  }
}

export default useSessionList
