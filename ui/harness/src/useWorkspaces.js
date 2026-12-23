import { useCallback, useEffect, useRef, useState } from 'react'
import api from './api'

const WORKSPACES_CACHE_KEY = 'harness.cache.workspaces.v1'

const byFavoriteThenName = (a, b) => Number(Boolean(b.favorite)) - Number(Boolean(a.favorite)) || a.name.localeCompare(b.name)

const readCachedCatalog = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(WORKSPACES_CACHE_KEY) || 'null')
    if (!saved || !Array.isArray(saved.workspaces)) return null
    return {
      workspaces: saved.workspaces.filter(item => item && typeof item.id === 'string' && !item.deleted),
      available: Array.isArray(saved.available) ? saved.available : [],
    }
  } catch {
    return null
  }
}

const writeCachedCatalog = (workspaces, available) => {
  try {
    localStorage.setItem(WORKSPACES_CACHE_KEY, JSON.stringify({ workspaces, available }))
  } catch {
    // ignore storage errors
  }
}

const sameWorkspace = (a, b) => a.id === b.id
  && a.name === b.name
  && a.cwd === b.cwd
  && Boolean(a.favorite) === Boolean(b.favorite)
  && a.machine === b.machine
  && a.updatedAt === b.updatedAt

const reconcileWorkspaces = (previous, next) => {
  if (previous.length === next.length && next.every((item, index) => sameWorkspace(previous[index], item))) {
    return previous
  }
  const byId = new Map(previous.map(item => [item.id, item]))
  return next.map(item => {
    const old = byId.get(item.id)
    return old && sameWorkspace(old, item) ? old : item
  })
}

const sameAvailable = (previous, next) => previous.length === next.length
  && next.every((item, index) => previous[index] === item)

// Workspace list without deleted rows, with favorites first, then name.
const useWorkspaces = () => {
  const [initialRoutes] = useState(() => api.cachedMachines())
  const [initialCatalog] = useState(() => (initialRoutes ? readCachedCatalog() : null))
  const [workspaces, setWorkspaces] = useState(() => initialCatalog?.workspaces || [])
  const [workspacesLoaded, setWorkspacesLoaded] = useState(false)
  const [available, setAvailable] = useState(() => initialCatalog?.available || [])
  const [routesReady, setRoutesReady] = useState(() => Boolean(initialRoutes))
  const [self, setSelf] = useState(() => initialRoutes?.self || null)
  const revision = useRef(0)
  const machines = useRef(initialRoutes?.machines || [])

  const loadWorkspaces = useCallback(async () => {
    const current = ++revision.current
    try {
      const routes = await api.loadMachines()
      // A route change during discovery starts a new load on the same request.
      if (current !== revision.current) return
      machines.current = routes.machines
      setSelf(routes.self)
      setRoutesReady(true)
      const { workspaces: list, available: nextAvailable } = await api.listWorkspaces(routes)
      if (current !== revision.current) return
      const sorted = list.filter((item) => !item.deleted).sort(byFavoriteThenName)
      setAvailable(prev => (sameAvailable(prev, nextAvailable) ? prev : nextAvailable))
      setWorkspaces(prev => {
        const reconciled = reconcileWorkspaces(prev, sorted)
        if (reconciled !== prev) writeCachedCatalog(reconciled, nextAvailable)
        return reconciled
      })
    } catch {
      // Keep the last list until the next refresh.
    } finally {
      if (current === revision.current) setWorkspacesLoaded(true)
    }
  }, [])

  useEffect(() => {
    loadWorkspaces()
    const timer = setInterval(loadWorkspaces, 3000)
    window.addEventListener('pyroh:remotes-changed', loadWorkspaces)
    window.addEventListener('focus', loadWorkspaces)
    window.addEventListener('online', loadWorkspaces)
    return () => {
      revision.current += 1
      clearInterval(timer)
      window.removeEventListener('pyroh:remotes-changed', loadWorkspaces)
      window.removeEventListener('focus', loadWorkspaces)
      window.removeEventListener('online', loadWorkspaces)
    }
  }, [loadWorkspaces])

  const putWorkspace = (workspace) => {
    if (workspace.machine && !machines.current.includes(workspace.machine)) return false
    revision.current += 1
    setWorkspaces((prev) => {
      const next = [...prev.filter((item) => item.id !== workspace.id), workspace].sort(byFavoriteThenName)
      writeCachedCatalog(next, available)
      return next
    })
    return true
  }

  const deleteWorkspace = async (id) => {
    await api.setWorkspaceDeleted(id, true)
    revision.current += 1
    setWorkspaces((prev) => {
      const next = prev.filter((item) => item.id !== id)
      writeCachedCatalog(next, available)
      return next
    })
  }

  return { workspaces, workspacesLoaded, available, self, routesReady, putWorkspace, deleteWorkspace }
}

export default useWorkspaces
