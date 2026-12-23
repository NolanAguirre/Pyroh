import { useEffect, useState } from 'react'
import { useWorkspaceApi } from './common/workspaceApi'

const EMPTY_REGISTRY = { modes: [], panels: [], pluginErrors: [] }
const registryCache = new Map()

// Modes and panels allowed for the active workspace, plus plugins that failed to load.
const useRegistry = (workspaceId) => {
  const api = useWorkspaceApi()
  const key = workspaceId || `@${api.machine || ''}`
  const [registry, setRegistry] = useState(() => registryCache.get(key) || EMPTY_REGISTRY)

  useEffect(() => {
    const cached = registryCache.get(key)
    if (cached) setRegistry(cached)
    const controller = new AbortController()
    api
      .getRegistry(workspaceId, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return
        const next = {
          modes: Array.isArray(data.modes) ? data.modes : [],
          panels: Array.isArray(data.panels) ? data.panels : [],
          pluginErrors: Array.isArray(data.pluginErrors) ? data.pluginErrors : [],
        }
        registryCache.set(key, next)
        setRegistry(next)
      })
      .catch((err) => {
        if (controller.signal.aborted || err?.name === 'AbortError') return
        if (!registryCache.has(key)) setRegistry(EMPTY_REGISTRY)
      })
    return () => controller.abort()
  }, [api, key, workspaceId])

  return registry
}

export default useRegistry
