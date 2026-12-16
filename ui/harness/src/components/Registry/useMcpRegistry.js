import { useEffect, useRef, useState } from 'react'
import { useWorkspaceApi } from '../../common/workspaceApi'

const useMcpRegistry = workspaceId => {
  const api = useWorkspaceApi()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [actionError, setActionError] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [version, setVersion] = useState(0)
  const mounted = useRef(false)
  const writing = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    api.getMcpRegistry(workspaceId, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return
        setData(result)
        setError(null)
        setLoading(false)
      })
      .catch(err => {
        if (controller.signal.aborted) return
        setError(err.message)
        setLoading(false)
      })
    return () => controller.abort()
  }, [workspaceId, version])

  const refresh = () => {
    setConflict(false)
    setNotice(null)
    setActionError(false)
    setLoading(true)
    setVersion(value => value + 1)
  }

  const mutate = async operation => {
    if (writing.current || loading || conflict) return false
    writing.current = true
    setBusy(true)
    setNotice(null)
    setActionError(false)
    try {
      const result = await operation()
      if (!mounted.current) return false
      setData(result)
      setError(null)
      setNotice('Saved. Changes apply on the next provider turn.')
      setLoading(true)
      setVersion(value => value + 1)
      return true
    } catch (err) {
      if (!mounted.current) return false
      setActionError(true)
      setConflict(err.status === 409)
      setNotice(err.status === 409
        ? 'The registry changed elsewhere. Your changes were not saved. Reload the registry and reopen the editor before saving.'
        : err.message)
      return false
    } finally {
      writing.current = false
      if (mounted.current) setBusy(false)
    }
  }

  return { data, loading, busy, error, notice, actionError, conflict, refresh, mutate }
}

export default useMcpRegistry
