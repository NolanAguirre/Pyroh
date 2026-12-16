import { useCallback, useEffect, useState } from 'react'
import { useWorkspaceApi } from '../../common/workspaceApi'

const REFRESH_MS = 30000

const useSchedulerJobs = () => {
  const api = useWorkspaceApi()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [request, setRequest] = useState(0)
  const refresh = useCallback(() => setRequest((current) => current + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer

    const load = async () => {
      setLoading(true)
      try {
        const result = await api.getSchedulerJobs({ signal })
        if (signal.aborted) return
        setData({ ...result, receivedAt: Date.now() })
        setError('')
      } catch (err) {
        if (!signal.aborted) setError(err.message || 'Request failed.')
      } finally {
        if (!signal.aborted) {
          setLoading(false)
          timer = window.setTimeout(refresh, REFRESH_MS)
        }
      }
    }

    load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [request, refresh])

  return { data, loading, error, refresh }
}

export default useSchedulerJobs
