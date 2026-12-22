import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import api from './api'
import useSessionList, { setPendingArchive, updateSessionLists } from './useSessionList'
import { descendantIds } from './common/workspaceSessions'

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

// Only merge the field that was edited. Other actions on the same row
// can finish in a different order, including after a machine switch.
const edits = new Map()
const editSession = async (workspaceId, id, field, request) => {
  const key = `${id}:${field}`
  edits.set(key, request)
  try {
    const { session } = await request
    if (edits.get(key) === request) {
      updateSessionLists(workspaceId, rows => {
        const index = rows.findIndex(item => item.id === id)
        if (index < 0) return rows
        const next = [...rows]
        next[index] = { ...rows[index], [field]: session[field] }
        return next
      })
    }
    return session
  } finally {
    if (edits.get(key) === request) edits.delete(key)
  }
}

// Sessions for the active workspace plus rename, archive, and pin actions.
// `leaveSession` runs when the active session gets hidden by archiving.
const useWorkspaceSessions = (activeWorkspaceId, activeId, leaveSession, searchingSessionId = false) => {
  const [showArchived, setShowArchived] = useState(false)
  const includeArchived = showArchived || searchingSessionId
  const { sessions, sessionsReadyFor, sessionsFailed, loadSessions, archiveChange } =
    useSessionList(activeWorkspaceId, includeArchived)
  const [archiveError, setArchiveError] = useState(null)
  const [pinBusy, setPinBusy] = useState(false)
  const [pinError, setPinError] = useState(null)
  const selection = useRef(null)
  useLayoutEffect(() => {
    selection.current = { activeWorkspaceId, activeId, showArchived, leaveSession }
    return () => { selection.current = null }
  }, [activeWorkspaceId, activeId, showArchived, leaveSession])

  const optimisticSessions = useMemo(() => {
    if (!archiveChange) return sessions
    const { ids, archived } = archiveChange
    return sessions.map(item => ids.has(item.id) && Boolean(item.archived) !== archived
      ? { ...item, archived } : item)
  }, [sessions, archiveChange])

  const addSession = session => {
    const workspaceId = session.workspaceId || activeWorkspaceId
    updateSessionLists(workspaceId, (rows, id, includeArchived) => {
      if (id !== workspaceId || (session.archived && !includeArchived)) return rows
      return [session, ...rows.filter(item => item.id !== session.id)]
    })
  }

  const renameSession = (id, name) =>
    editSession(activeWorkspaceId, id, 'name', api.setSessionName(id, name))

  const changeArchive = async (ids, archived) => {
    if (archiveChange || !ids.length) return
    setPendingArchive(activeWorkspaceId, {
      ids: archived ? descendantIds(sessions, ids, true) : new Set(ids),
      archived,
    })
    setArchiveError(null)
    try {
      if (!archived) {
        const { session } = await api.setSessionArchived(ids[0], false)
        updateSessionLists(activeWorkspaceId, (rows, workspaceId, includeArchived) => {
          if (rows.some(item => item.id === session.id)) {
            return rows.map(item => item.id === session.id ? { ...item, archived: false } : item)
          }
          if (!includeArchived && workspaceId === session.workspaceId) return [session, ...rows]
          return rows
        })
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
          updateSessionLists(activeWorkspaceId, rows => {
            const currentIds = descendantIds(rows, batchIds)
            if (!rows.some(item => currentIds.has(item.id))) return rows
            return rows.map(item => currentIds.has(item.id) ? { ...item, archived: true } : item)
          })
        }
        pending = sessions.filter(item => item.workspaceId === activeWorkspaceId && item.mode === 'token-waste'
          && archivedIds.has(item.sourceSessionId)
          && !archivedIds.has(item.id)
          && !requested.has(item.id)).map(item => item.id)
      }
      const selected = selection.current
      if (selected?.activeWorkspaceId === activeWorkspaceId && !selected.showArchived && archivedIds.has(selected.activeId)) {
        selected.leaveSession()
      }
      if (failure) setArchiveError({
        workspaceId: activeWorkspaceId,
        message: failure.reason?.message || 'Failed to archive sessions',
      })
    } catch (error) {
      setArchiveError({ workspaceId: activeWorkspaceId, message: error.message })
    } finally {
      setPendingArchive(activeWorkspaceId, null)
    }
  }

  const archiveSessions = ids => changeArchive(ids, true)
  const archiveSession = (id, archived) => changeArchive([id], archived)
  const sidebarSessions = useHiddenParents(optimisticSessions)

  const pinSession = async (id, pinned) => {
    if (pinBusy) return
    setPinBusy(true)
    setPinError(null)
    try {
      await editSession(activeWorkspaceId, id, 'pinned', api.setSessionPinned(id, pinned))
    } catch (error) {
      setPinError({ workspaceId: activeWorkspaceId, message: error.message })
    } finally {
      setPinBusy(false)
    }
  }

  return {
    sessions: sidebarSessions,
    sessionsReadyFor,
    sessionsHaveArchived: includeArchived,
    sessionsFailed,
    showArchived,
    setShowArchived,
    archiveBusy: Boolean(archiveChange),
    archiveError: archiveError?.workspaceId === activeWorkspaceId ? archiveError?.message : null,
    pinBusy,
    pinError: pinError?.workspaceId === activeWorkspaceId ? pinError?.message : null,
    loadSessions,
    addSession,
    renameSession,
    archiveSession,
    archiveSessions,
    pinSession,
  }
}

export default useWorkspaceSessions
