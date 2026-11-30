import { useCallback, useEffect, useState } from 'react'
import api from './api'

const byFavoriteThenName = (a, b) => Number(Boolean(b.favorite)) - Number(Boolean(a.favorite)) || a.name.localeCompare(b.name)

// Workspace list without deleted rows, with favorites first, then name.
const useWorkspaces = () => {
  const [workspaces, setWorkspaces] = useState([])
  const [workspacesLoaded, setWorkspacesLoaded] = useState(false)

  const loadWorkspaces = useCallback(() => {
    api
      .listWorkspaces()
      .then(({ workspaces: list }) => {
        setWorkspaces(list.filter((item) => !item.deleted).sort(byFavoriteThenName))
        setWorkspacesLoaded(true)
      })
      .catch(() => {
        setWorkspacesLoaded(true)
      })
  }, [])

  useEffect(() => {
    loadWorkspaces()
    const timer = setInterval(loadWorkspaces, 3000)
    window.addEventListener('pyroh:remotes-changed', loadWorkspaces)
    window.addEventListener('focus', loadWorkspaces)
    window.addEventListener('online', loadWorkspaces)
    return () => {
      clearInterval(timer)
      window.removeEventListener('pyroh:remotes-changed', loadWorkspaces)
      window.removeEventListener('focus', loadWorkspaces)
      window.removeEventListener('online', loadWorkspaces)
    }
  }, [loadWorkspaces])

  const putWorkspace = (workspace) => {
    setWorkspaces((prev) => [...prev.filter((item) => item.id !== workspace.id), workspace].sort(byFavoriteThenName))
  }

  const deleteWorkspace = async (id) => {
    await api.setWorkspaceDeleted(id, true)
    setWorkspaces((prev) => prev.filter((item) => item.id !== id))
  }

  return { workspaces, workspacesLoaded, putWorkspace, deleteWorkspace }
}

export default useWorkspaces
