import { useEffect, useState } from 'react'
import { useWorkspaceApi } from './common/workspaceApi'

// Modes and panels allowed for the active workspace, plus plugins that failed to load.
const useRegistry = (workspaceId) => {
  const api = useWorkspaceApi()
  const [registry, setRegistry] = useState({ modes: [], panels: [], pluginErrors: [] })

  useEffect(() => {
    let cancelled = false
    api
      .getRegistry(workspaceId)
      .then((data) => {
        if (cancelled) return
        setRegistry({
          modes: Array.isArray(data.modes) ? data.modes : [],
          panels: Array.isArray(data.panels) ? data.panels : [],
          pluginErrors: Array.isArray(data.pluginErrors) ? data.pluginErrors : [],
        })
      })
      .catch(() => { if (!cancelled) setRegistry({ modes: [], panels: [], pluginErrors: [] }) })
    return () => { cancelled = true }
  }, [workspaceId])

  return registry
}

export default useRegistry
