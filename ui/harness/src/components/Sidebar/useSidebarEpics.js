import { useEffect, useState } from 'react'
import api from '../../api'
import { listEpicExecutions } from '../Kanban/epicExecutionApi'

const empty = new Map()

const useSidebarEpics = (workspaceId, sessions) => {
  const [cache, setCache] = useState(null)
  const epics = cache?.workspaceId === workspaceId ? cache?.epics || empty : empty
  const missing = new Set()
  for (const session of sessions) {
    if (Array.isArray(session.sidebarPath)) {
      for (const entry of session.sidebarPath) {
        if (entry?.kind === 'epic' && entry.id && !entry.title && !epics.has(entry.id)) missing.add(entry.id)
      }
    }
    const id = session.epicJob?.executionId
    if (id && !epics.has(id)) missing.add(id)
  }
  const missingIds = [...missing].sort().join(',')

  useEffect(() => {
    if (!workspaceId || !missingIds) return
    const controller = new AbortController()
    listEpicExecutions(workspaceId, controller.signal)
      .then(({ executions }) => {
        if (controller.signal.aborted) return
        const byId = new Map()
        for (const execution of executions) {
          const { sourceSessionId } = api.adoptSession(workspaceId, execution)
          byId.set(execution.id, { sourceSessionId, title: execution.snapshot?.epic?.title })
        }
        setCache({ workspaceId, epics: byId })
      })
      .catch(() => {
        // Keep attempts accessible by execution ID when metadata is unavailable.
      })
    return () => controller.abort()
  }, [workspaceId, missingIds])

  return epics
}

export default useSidebarEpics
