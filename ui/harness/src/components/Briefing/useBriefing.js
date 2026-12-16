import { useCallback, useEffect, useRef, useState } from 'react'
import { useWorkspaceApi } from '../../common/workspaceApi'

const POLL_INTERVAL_MS = 3000

const useBriefing = () => {
  const api = useWorkspaceApi()
  const [isOpen, setIsOpen] = useState(false)
  const [state, setState] = useState(null)
  const [requesting, setRequesting] = useState(false)
  const [pruning, setPruning] = useState(false)
  const [pruneError, setPruneError] = useState('')
  const [error, setError] = useState('')
  const [saves, setSaves] = useState([])
  const [completedIds, setCompletedIds] = useState([])
  const busy = useRef(false)
  const queue = useRef(Promise.resolve())
  const acknowledged = useRef(new Set())
  const pendingSaves = useRef(new Map())
  const snapshot = useRef(null)
  const readVersion = useRef(0)

  // Serialize saves without making a click wait for a source scan.
  const enqueue = useCallback(task => {
    const request = queue.current.then(task)
    queue.current = request.catch(() => {})
    return request
  }, [])

  const apply = useCallback(next => {
    snapshot.current = next
    if (!next) return
    const hidden = new Set(acknowledged.current)
    pendingSaves.current.forEach(operation => operation.briefIds.forEach(id => hidden.add(id)))
    setState({
      ...next,
      topics: next.topics?.map(topic => ({
        ...topic,
        briefs: topic.briefs.filter(brief => !hidden.has(brief.id)),
      })).filter(topic => topic.briefs.length),
    })
  }, [])

  const save = useCallback(async operation => {
    if (pendingSaves.current.has(operation.briefIds)) return false
    pendingSaves.current.set(operation.briefIds, operation)
    apply(snapshot.current)
    setSaves(current => [...current.filter(item => item.briefIds !== operation.briefIds), { ...operation, pending: true }])
    try {
      await enqueue(() => api.acknowledgeBriefing(operation.briefIds, operation.kind))
      operation.briefIds.forEach(id => acknowledged.current.add(id))
      pendingSaves.current.delete(operation.briefIds)
      // Save responses must not replace newer generation or coverage reads.
      apply(snapshot.current)
      setSaves(current => current.filter(item => item.briefIds !== operation.briefIds))
      return true
    } catch (err) {
      pendingSaves.current.delete(operation.briefIds)
      apply(snapshot.current)
      setCompletedIds(current => current.filter(id => !operation.briefIds.includes(id) || acknowledged.current.has(id)))
      setSaves(current => current.map(item => item.briefIds === operation.briefIds
        ? { ...operation, pending: false, error: err.message || 'Could not save briefing progress' }
        : item))
      return false
    }
  }, [enqueue, apply])

  const acknowledge = useCallback((briefIds, kind = 'seen') => {
    if (!briefIds.length) return Promise.resolve(true)
    return save({ briefIds: [...new Set(briefIds)], kind })
  }, [save])

  const complete = useCallback(id => {
    setCompletedIds(current => current.includes(id) ? current : [...current, id])
    return acknowledge([id], 'listened')
  }, [acknowledge])

  // Completion requests publish their own briefs. Opening or refreshing
  // never opts every conversation into summarization.
  const refresh = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    setRequesting(true)
    setError('')
    const version = ++readVersion.current
    try {
      const next = await api.getBriefing()
      if (version === readVersion.current) apply(next)
    } catch (err) {
      if (version === readVersion.current) setError(err.message || 'Could not request a briefing. Try Refresh briefing.')
    } finally {
      busy.current = false
      setRequesting(false)
    }
  }, [apply])

  const prune = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    setPruning(true)
    setPruneError('')
    const version = ++readVersion.current
    try {
      const next = await api.requestBriefingPrune(snapshot.current?.prune?.id || null)
      if (version === readVersion.current) {
        apply(next)
        setError('')
      }
    } catch (err) {
      if (version === readVersion.current) setPruneError(err.message || 'Could not prune and summarize. Try again.')
    } finally {
      busy.current = false
      setPruning(false)
    }
  }, [apply])

  const open = useCallback(() => {
    setIsOpen(true)
    refresh()
  }, [refresh])

  const close = useCallback(() => setIsOpen(false), [])

  useEffect(() => {
    if (!isOpen || requesting || pruning) return
    const shouldPoll = true
    const controller = new AbortController()
    const timer = { id: null }
    const poll = async () => {
      if (controller.signal.aborted || busy.current) return
      clearTimeout(timer.id)
      const version = ++readVersion.current
      try {
        const next = await api.getBriefing({ signal: controller.signal })
        if (controller.signal.aborted || version !== readVersion.current) return
        apply(next)
        setError('')
      } catch (err) {
        if (controller.signal.aborted || version !== readVersion.current) return
        setError(err.message || 'Could not update the briefing.')
        if (shouldPoll) timer.id = setTimeout(poll, POLL_INTERVAL_MS)
      }
    }
    if (shouldPoll) timer.id = setTimeout(poll, POLL_INTERVAL_MS)
    window.addEventListener('focus', poll)
    window.addEventListener('harness:briefing-agents-changed', poll)
    window.addEventListener('harness:completion-delivered', poll)
    return () => {
      controller.abort()
      clearTimeout(timer.id)
      window.removeEventListener('focus', poll)
      window.removeEventListener('harness:briefing-agents-changed', poll)
      window.removeEventListener('harness:completion-delivered', poll)
    }
  }, [isOpen, requesting, pruning, state, apply])

  return { isOpen, state, requesting, pruning, pruneError, error, saves, completedIds, acknowledge, complete, retrySave: save, open, close, refresh, prune }
}

export default useBriefing
