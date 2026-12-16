import { createContext, useContext } from 'react'
import { apiFor } from '../api'

export const WorkspaceContext = createContext(null)
export const useWorkspaceId = () => useContext(WorkspaceContext)
export const useWorkspaceApi = () => apiFor(useWorkspaceId())
