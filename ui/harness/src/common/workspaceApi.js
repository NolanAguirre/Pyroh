import { createContext, useContext, useEffect, useState } from 'react'
import api, { apiFor } from '../api'

export const WorkspaceContext = createContext(null)
export const useWorkspaceId = () => useContext(WorkspaceContext)
export const useWorkspaceApi = () => apiFor(useWorkspaceId())

export const useRouteRevision = id => {
  const [revision, setRevision] = useState(0)
  useEffect(() => api.subscribeRoute(id, () => setRevision(value => value + 1)), [id])
  return revision
}
