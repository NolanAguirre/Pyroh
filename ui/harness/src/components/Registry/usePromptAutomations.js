import { useEffect, useState } from 'react'
import { useWorkspaceApi } from '../../common/workspaceApi'

const usePromptAutomations = () => {
  const api = useWorkspaceApi()
  const [catalog, setCatalog] = useState(null)
  const [executions, setExecutions] = useState([])
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    Promise.allSettled([
      api.listPromptAutomations({ signal: controller.signal }),
      api.listPromptAutomationExecutions({ signal: controller.signal }),
    ]).then(([rules, history]) => {
      if (controller.signal.aborted) return
      if (rules.status === 'fulfilled') setCatalog(rules.value)
      if (history.status === 'fulfilled') setExecutions(history.value.executions || [])
      const errors = [rules, history].filter(result => result.status === 'rejected')
      setError(errors.map(result => result.reason.message).join(' ') || null)
      setLoading(false)
    })
    return () => controller.abort()
  }, [revision])

  const saved = (rule) => {
    setCatalog(current => ({
      ...current,
      rules: [...current.rules.filter(item => item.id !== rule.id), rule],
    }))
  }
  const removed = (id) => setCatalog(current => ({ ...current, rules: current.rules.filter(rule => rule.id !== id) }))
  const refresh = () => setRevision(current => current + 1)

  return { catalog, executions, error, loading, saved, removed, refresh }
}

export default usePromptAutomations
