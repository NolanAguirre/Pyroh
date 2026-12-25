import { useEffect, useState } from 'react'
import { useWorkspaceApi } from './common/workspaceApi'

const EMPTY_REGISTRY = { modes: [], panels: [], pluginErrors: [] }
const registryCache = new Map()
const listeners = new Set()

export const invalidateRegistry = workspaceId => {
  registryCache.delete(workspaceId)
  for (const refresh of listeners) refresh(workspaceId)
}

// Modes and panels allowed for the active workspace, plus plugins that failed to load.
const useRegistry = (workspaceId) => {
  const api = useWorkspaceApi()
  const key = workspaceId || `@${api.machine || ''}`
  const [state, setState] = useState(null)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const refresh = id => {
      if (id === key) setRevision(value => value + 1)
    }
    listeners.add(refresh)
    return () => listeners.delete(refresh)
  }, [key])

  useEffect(() => {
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
        setState({ key, registry: next })
      })
      .catch((err) => {
        if (controller.signal.aborted || err?.name === 'AbortError') return
        if (!registryCache.has(key)) setState({ key, registry: EMPTY_REGISTRY })
      })
    return () => controller.abort()
  }, [api, key, workspaceId, revision])

  return state?.key === key ? state.registry : registryCache.get(key) || EMPTY_REGISTRY
}

export default useRegistry
