import { useMemo } from 'react'

// Titles come from the same workspace snapshot as the membership. An older
// execution need not be present in the most recent page of executions.
const useSidebarEpics = (workspaceId, sessions) => useMemo(() => {
  const epics = new Map()
  for (const session of sessions) {
    if (session.workspaceId !== workspaceId) continue
    for (const entry of session.sidebarPath || []) {
      if (entry.kind === 'epic' && entry.title) epics.set(entry.id, { title: entry.title })
    }
  }
  return epics
}, [workspaceId, sessions])

export default useSidebarEpics
