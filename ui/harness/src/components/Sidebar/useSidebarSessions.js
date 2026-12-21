import { useEffect, useMemo, useState } from 'react'

export const LATEST_KEPT = 10
const ARCHIVED_PAGE = 50

const byLatest = (a, b) => (b.createdAt || 0) - (a.createdAt || 0) || String(a.id).localeCompare(String(b.id))

const useSidebarSessions = ({ sessions, hierarchy, searchQuery, showArchived, workspaceId }) => {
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
        return name.includes(query) || provider.includes(query) || model.includes(query) || id.includes(query)
      })
      : sessions
    return [...matched].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
  }, [sessions, searchQuery])

  const { mainSessions, archivedSessions } = useMemo(() => ({
    mainSessions: filteredSessions.filter(s => s.pinned || !s.archived),
    archivedSessions: filteredSessions.filter(s => !s.pinned && s.archived),
  }), [filteredSessions])
  const shownSessions = [...mainSessions, ...archivedSessions.slice(0, archivedLimit)]
  const hiddenArchived = Math.max(0, archivedSessions.length - archivedLimit)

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
