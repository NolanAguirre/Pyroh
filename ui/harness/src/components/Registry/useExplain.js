import { useEffect, useState } from 'react'
import { useWorkspaceApi } from '../../common/workspaceApi'

const useExplain = (workspaceId, provider) => {
  const api = useWorkspaceApi()
  const [refreshToken, setRefreshToken] = useState(0)
  const [state, setState] = useState({ data: null, error: null, loading: true })

  useEffect(() => {
    const controller = new AbortController()
    setState((prev) => ({ ...prev, loading: true, error: null }))
    api
      .explainRegistry(workspaceId || null, { provider: provider || undefined }, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setState({ workspaceId, data, error: null, loading: false })
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        setState((prev) => ({ ...prev, error: err.message, loading: false }))
      })
    return () => controller.abort()
  }, [workspaceId, provider, refreshToken])

  return { ...state, data: state.workspaceId === workspaceId ? state.data : null, refresh: () => setRefreshToken((n) => n + 1) }
}

export default useExplain
