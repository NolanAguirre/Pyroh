import { useEffect, useState } from 'react'
import { useRouteRevision, useWorkspaceApi } from '../common/workspaceApi'

const useWorkspaceDeployments = workspaceId => {
  const api = useWorkspaceApi()
  const routeRevision = useRouteRevision(workspaceId)
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState(null)

  useEffect(() => {
    if (!workspaceId) return
    const controller = new AbortController()
    setState(null)
    api.getWorkspaceDeployments(workspaceId, { signal: controller.signal })
      .then(data => {
        if (!controller.signal.aborted) setState({ workspaceId, data, error: '' })
      })
      .catch(error => {
        if (!controller.signal.aborted) setState({ workspaceId, data: null, error: error.message || 'Could not load deployments' })
      })
    return () => controller.abort()
  }, [api, workspaceId, revision, routeRevision])

  const current = state?.workspaceId === workspaceId ? state : null
  const refresh = () => {
    setState(null)
    setRevision(value => value + 1)
  }
  return { data: current?.data, error: current?.error, loading: Boolean(workspaceId && !current), refresh }
}

export default useWorkspaceDeployments
