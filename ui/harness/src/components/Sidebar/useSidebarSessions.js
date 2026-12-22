import { useEffect, useMemo, useState } from 'react'
import { sidebarName } from './visionLabels'

export const LATEST_KEPT = 10
const ARCHIVED_PAGE = 50

const byLatest = (a, b) => (b.createdAt || 0) - (a.createdAt || 0) || String(a.id).localeCompare(String(b.id))

const useSidebarSessions = ({ sessions, hierarchy, searchQuery, showArchived, workspaceId, workspaceNames, activeId }) => {
  const [archivedLimit, setArchivedLimit] = useState(ARCHIVED_PAGE)

  useEffect(() => {
    setArchivedLimit(ARCHIVED_PAGE)
  }, [showArchived, searchQuery, workspaceId])

  const filteredSessions = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    const searchingSessionId = query.startsWith('s_')
    const matched = query
      ? sessions.filter((s) => {
        const name = (s.name || '').toLowerCase()
        const provider = (s.provider || '').toLowerCase()
        const model = (s.model || '').toLowerCase()
        const id = (s.id || '').toLowerCase()
        if (searchingSessionId) return id.includes(query)
        if (s.parentWorkspaceId || s.workspaceId !== workspaceId) {
          const labels = [workspaceNames.get(s.workspaceId), workspaceNames.get(s.parentWorkspaceId), s.parentSessionName]
          if (labels.some(label => label?.toLowerCase().includes(query))) return true
        }
        return name.includes(query) || provider.includes(query) || model.includes(query) || id.includes(query)
          || sidebarName(s)?.toLowerCase().includes(query)
      })
      : sessions
    return [...matched].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
  }, [sessions, searchQuery, workspaceId, workspaceNames])

  const { mainSessions, archivedSessions } = useMemo(() => ({
    mainSessions: filteredSessions.filter(s => s.pinned || !s.archived),
    archivedSessions: filteredSessions.filter(s => !s.pinned && s.archived),
  }), [filteredSessions])
  const shownSessions = useMemo(() => {
    if (!archivedSessions.length) return mainSessions
    const selectedPath = new Set([activeId, ...hierarchy.ancestorIds(activeId)])
    const visibleArchived = archivedSessions.filter((session, index) =>
      index < archivedLimit || selectedPath.has(session.id))
    return [...mainSessions, ...visibleArchived]
  }, [activeId, hierarchy, archivedLimit, mainSessions, archivedSessions])
  const hiddenArchived = filteredSessions.length - shownSessions.length

  const sessionsToArchive = useMemo(() => {
    const unpinned = sessions
      .filter(session => !session.pinned && !session.archived && hierarchy.canBulkArchive(session))
      .sort(byLatest)
    const keptRoots = new Set(unpinned
      .filter(session => hierarchy.isRoot(session))
      .slice(0, LATEST_KEPT)
      .map(session => session.id))
    for (const session of sessions) {
      if (session.pinned && hierarchy.isRoot(session)) keptRoots.add(session.id)
    }
    return unpinned.filter(session => !keptRoots.has(hierarchy.rootId(session)))
  }, [sessions, hierarchy])

  const showMoreArchived = () => setArchivedLimit(limit => limit + ARCHIVED_PAGE)

  return { filteredSessions, shownSessions, hiddenArchived, sessionsToArchive, showMoreArchived }
}

export default useSidebarSessions
