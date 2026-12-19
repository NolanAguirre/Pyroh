import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  && a.lastInteractionAt === b.lastInteractionAt
  && a.status === b.status
  && a.name === b.name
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

// Only the optimistic preview follows token-waste links. Those sessions need separate requests.
const descendantIds = (sessions, rootIds, includeTokenWaste = false) => {
  const children = new Map()
  const addChild = (parentId, id) => {
    if (!parentId) return
    if (!children.has(parentId)) children.set(parentId, [])
    children.get(parentId).push(id)
  }
  for (const item of sessions) {
    if (item.childKind !== 'fork') addChild(item.parentSessionId, item.id)
    if (includeTokenWaste && item.mode === 'token-waste') addChild(item.sourceSessionId, item.id)
  }
  const ids = new Set(rootIds)
  const pending = [...ids]
  while (pending.length) {
    for (const childId of children.get(pending.pop()) || []) {
      if (ids.has(childId)) continue
      ids.add(childId)
      pending.push(childId)
    }
  }
  return ids
}

// Sessions for the active workspace plus rename, archive, and pin actions.
// `leaveSession` runs when the active session gets hidden by archiving.
const useWorkspaceSessions = (activeWorkspaceId, activeId, leaveSession, searchingSessionId = false) => {
  const [sessions, setSessions] = useState([])
  const [sessionsReadyFor, setSessionsReadyFor] = useState(null)
  const [sessionsHaveArchived, setSessionsHaveArchived] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const includeArchived = showArchived || searchingSessionId
  const [archiveChange, setArchiveChange] = useState(null)
  const archiveWorkspaceId = archiveChange?.workspaceId
  const [archiveError, setArchiveError] = useState(null)
  const [pinBusy, setPinBusy] = useState(false)
  const [pinError, setPinError] = useState(null)
  const sessionsRequest = useRef(0)
  const inFlight = useRef(null)
  const selection = useRef(null)
  selection.current = { activeWorkspaceId, activeId, showArchived, leaveSession }

  const optimisticSessions = useMemo(() => {
    if (!archiveChange || archiveChange.workspaceId !== sessionsReadyFor) return sessions
    const { ids, archived } = archiveChange
    return sessions.map(item => ids.has(item.id) && Boolean(item.archived) !== archived
      ? { ...item, archived } : item)
  }, [sessions, sessionsReadyFor, archiveChange])

  const loadSessions = useCallback(() => {
    if (!activeWorkspaceId) {
      sessionsRequest.current += 1
      inFlight.current = null
      setSessions([])
      setSessionsReadyFor(null)
      return
    }
    // Resume with a fresh list when the archive finishes, including after a partial failure.
    if (activeWorkspaceId === archiveWorkspaceId) return
    const workspaceId = activeWorkspaceId
    const key = `${workspaceId}:${includeArchived}`
    if (inFlight.current?.key === key) return inFlight.current.promise
    const request = ++sessionsRequest.current
    const promise = api
      .listSessions(workspaceId, includeArchived)
      .then(({ sessions: list }) => {
        if (request !== sessionsRequest.current) return
        setSessions(prev => {
          const byId = new Map(prev.map(item => [item.id, item]))
          return list.map(row => {
            const item = withScopedPaths(row)
            const old = byId.get(item.id)
            return old && sameSessionRow(old, item) ? old : item
          })
        })
        setSessionsHaveArchived(includeArchived)
        setSessionsReadyFor(workspaceId)
      })
      .catch(() => {
        // Keep the last successful list during a temporary refresh failure.
        // sessionsReadyFor prevents showing it in a different workspace.
      })
      .finally(() => {
        if (inFlight.current?.request === request) inFlight.current = null
      })
    inFlight.current = { key, request, promise }
    return promise
  }, [activeWorkspaceId, includeArchived, archiveWorkspaceId])

  useEffect(() => {
    loadSessions()
  }, [loadSessions])

  const addSession = (session) => {
    // Older list requests may not include the session just created.
    sessionsRequest.current += 1
    inFlight.current = null
    setSessions((prev) => [session, ...prev.filter((item) => item.id !== session.id)])
    setSessionsReadyFor(activeWorkspaceId)
  }

  const renameSession = async (id, name) => {
    const { session } = await api.setSessionName(id, name)
    setSessions(current => current.map(item => item.id === id ? { ...item, ...session } : item))
    return session
  }

  const changeArchive = async (ids, archived) => {
    if (archiveChange || !ids.length) return
    // A list already in flight may still contain the pre-click archive flags.
    sessionsRequest.current += 1
    inFlight.current = null
    setArchiveChange({
      workspaceId: activeWorkspaceId,
      ids: archived ? descendantIds(sessions, ids, true) : new Set(ids),
      archived,
    })
    setArchiveError(null)
    try {
      if (!archived) {
        const { session } = await api.setSessionArchived(ids[0], false)
        setSessions(current => current.map(item => item.id === session.id ? { ...item, ...session } : item))
        return
      }
      const requested = new Set()
      const archivedIds = new Set()
      let pending = [...new Set(ids)]
      let failure = null
      while (pending.length) {
        pending.forEach(id => requested.add(id))
        const results = await Promise.allSettled(pending.map(id => api.setSessionArchived(id, true)))
        const confirmed = results.flatMap(result => result.status === 'fulfilled' ? [result.value.session] : [])
        failure ||= results.find(result => result.status === 'rejected')
        const confirmedIds = confirmed.map(session => session.id)
        const batchIds = descendantIds(sessions, confirmedIds)
        batchIds.forEach(id => archivedIds.add(id))
        if (confirmed.length) {
          const byId = new Map(confirmed.map(session => [session.id, session]))
          setSessions(current => {
            const currentIds = descendantIds(current, confirmedIds)
            return current.map(item => currentIds.has(item.id)
              ? { ...item, ...byId.get(item.id), archived: true } : item)
          })
        }
        pending = sessions.filter(item => item.mode === 'token-waste'
          && archivedIds.has(item.sourceSessionId)
          && !archivedIds.has(item.id)
          && !requested.has(item.id)).map(item => item.id)
      }
      const selected = selection.current
      if (selected.activeWorkspaceId === activeWorkspaceId && !selected.showArchived && archivedIds.has(selected.activeId)) {
        selected.leaveSession()
      }
      if (failure) setArchiveError(failure.reason?.message || 'Failed to archive sessions')
    } catch (error) { setArchiveError(error.message) }
    finally { setArchiveChange(null) }
  }

  const archiveSessions = ids => changeArchive(ids, true)
  const archiveSession = (id, archived) => changeArchive([id], archived)

  const pinSession = async (id, pinned) => {
    if (pinBusy) return
    setPinBusy(true)
    setPinError(null)
    try {
      const { session } = await api.setSessionPinned(id, pinned)
      setSessions(current => current.map(item => item.id === id ? { ...item, ...session } : item))
    } catch (error) { setPinError(error.message) }
    finally { setPinBusy(false) }
  }

  return {
    sessions: optimisticSessions,
    sessionsReadyFor,
    sessionsHaveArchived,
    showArchived,
    setShowArchived,
    archiveBusy: Boolean(archiveChange),
    archiveError,
    pinBusy,
    pinError,
    loadSessions,
    addSession,
    renameSession,
    archiveSession,
    archiveSessions,
    pinSession,
  }
}

export default useWorkspaceSessions
