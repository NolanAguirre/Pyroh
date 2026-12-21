import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import api from './api'
import { splitId, tagId } from './common/serviceRoutes'
import { descendantIds } from './common/workspaceSessions'

const withScopedPaths = session => {
  if (!session.sidebarPaths) return session
  const { machine } = splitId(session.workspaceId)
  if (!machine) return session
  const sidebarPaths = session.sidebarPaths.map(path => path.map(entry =>
    entry.kind === 'session' ? { ...entry, id: tagId(entry.id, machine) } : entry))
  return { ...session, sidebarPaths }
}

const sameSessionRow = (a, b) => a.updatedAt === b.updatedAt
  && a.workspaceId === b.workspaceId
  && a.parentWorkspaceId === b.parentWorkspaceId
  && a.parentSessionName === b.parentSessionName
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

// A restored child may be visible while its archived parent is omitted.
// Resolve each missing parent once without adding it to the visible list.
const useHiddenParents = sessions => {
  const [parents, setParents] = useState(() => new Map())
  const requested = useRef(new Set())
  useEffect(() => {
    const listed = new Set(sessions.map(session => session.id))
    for (const session of sessions) {
      const id = session.parentSessionId
      if (!id || session.childKind === 'fork' || session.parentWorkspaceId || listed.has(id) || requested.current.has(id)) continue
      requested.current.add(id)
      api.getSession(id).then(({ session: parent }) => {
        if (!parent) return
        const link = { parentWorkspaceId: parent.workspaceId, parentSessionName: parent.name }
        setParents(current => new Map(current).set(id, link))
      }).catch(error => {
        if (error.status !== 404) requested.current.delete(id)
      })
    }
  }, [sessions])

  return useMemo(() => {
    if (!parents.size) return sessions
    const listed = new Set(sessions.map(session => session.id))
    return sessions.map(session => {
      const parent = parents.get(session.parentSessionId)
      if (!parent || session.parentWorkspaceId || listed.has(session.parentSessionId) ||
        session.childKind === 'fork' || parent.parentWorkspaceId === session.workspaceId) return session
      return { ...session, ...parent }
    })
  }, [sessions, parents])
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
      .listSessions(workspaceId, includeArchived, { includeAttached: true })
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
    setSessions((prev) => [session, ...(sessionsReadyFor === activeWorkspaceId ? prev : [])
      .filter(item => item.id !== session.id)])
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
        pending = sessions.filter(item => item.workspaceId === activeWorkspaceId && item.mode === 'token-waste'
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
  const sidebarSessions = useHiddenParents(optimisticSessions)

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
    sessions: sidebarSessions,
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
