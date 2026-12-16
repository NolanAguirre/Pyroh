import { useCallback, useEffect, useRef, useState } from 'react'
import api from './api'

const byFavoriteThenName = (a, b) => Number(Boolean(b.favorite)) - Number(Boolean(a.favorite)) || a.name.localeCompare(b.name)

// Workspace list without deleted rows, with favorites first, then name.
const useWorkspaces = () => {
  const [workspaces, setWorkspaces] = useState([])
  const [workspacesLoaded, setWorkspacesLoaded] = useState(false)
  const [available, setAvailable] = useState([])
  const [routesReady, setRoutesReady] = useState(false)
  const [self, setSelf] = useState(null)
  const revision = useRef(0)
  const machines = useRef([])

  const loadWorkspaces = useCallback(async () => {
    const current = ++revision.current
    try {
      const routes = await api.loadMachines()
      // A route change during discovery starts a new load on the same request.
      if (current !== revision.current) return
      machines.current = routes.machines
      setSelf(routes.self)
      setRoutesReady(true)
      const { workspaces: list, available } = await api.listWorkspaces(routes)
      if (current !== revision.current) return
      setAvailable(available)
      setWorkspaces(list.filter((item) => !item.deleted).sort(byFavoriteThenName))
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
    setWorkspaces((prev) => [...prev.filter((item) => item.id !== workspace.id), workspace].sort(byFavoriteThenName))
    return true
  }

  const deleteWorkspace = async (id) => {
    await api.setWorkspaceDeleted(id, true)
    revision.current += 1
    setWorkspaces((prev) => prev.filter((item) => item.id !== id))
  }

  return { workspaces, workspacesLoaded, available, self, routesReady, putWorkspace, deleteWorkspace }
}

export default useWorkspaces
