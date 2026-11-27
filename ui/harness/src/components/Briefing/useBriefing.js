import { useCallback, useEffect, useRef, useState } from 'react'
import api from '../../api'

const POLL_INTERVAL_MS = 3000

const useBriefing = () => {
  const [isOpen, setIsOpen] = useState(false)
  const [state, setState] = useState(null)
  const [requesting, setRequesting] = useState(false)
  const [error, setError] = useState('')
  const [saves, setSaves] = useState([])
  const [completedIds, setCompletedIds] = useState([])
  const busy = useRef(false)
  const queue = useRef(Promise.resolve())
  const acknowledged = useRef(new Set())

  // Reads and writes share a queue so older snapshots cannot overtake a save.
  const enqueue = useCallback(task => {
    const request = queue.current.then(task)
    queue.current = request.catch(() => {})
    return request
  }, [])

  const apply = useCallback(next => {
    setState({
      ...next,
      topics: next.topics?.map(topic => ({
        ...topic,
        briefs: topic.briefs.filter(brief => !acknowledged.current.has(brief.id)),
      })).filter(topic => topic.briefs.length),
    })
  }, [])

  const save = useCallback(async operation => {
    setSaves(current => [...current.filter(item => item.briefIds !== operation.briefIds), { ...operation, pending: true }])
    try {
      await enqueue(async () => {
        const next = await api.acknowledgeBriefing(operation.briefIds, operation.kind)
        operation.briefIds.forEach(id => acknowledged.current.add(id))
        apply(next)
      })
      setSaves(current => current.filter(item => item.briefIds !== operation.briefIds))
      return true
    } catch (err) {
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

  // Generation is requested only by an open or refresh click, never an effect.
  const refresh = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    setRequesting(true)
    setError('')
    try {
      await enqueue(async () => apply(await api.requestBriefing()))
    } catch (err) {
      setError(err.message || 'Could not request a briefing. Try Refresh briefing.')
    } finally {
      busy.current = false
      setRequesting(false)
    }
  }, [enqueue, apply])

  const open = useCallback(() => {
    setIsOpen(true)
    refresh()
  }, [refresh])

  const close = useCallback(() => setIsOpen(false), [])

  useEffect(() => {
    if (!isOpen || requesting || !state?.pending) return
    const controller = new AbortController()
    const timer = { id: null }
    const poll = async () => {
      try {
        await enqueue(async () => {
          if (controller.signal.aborted) return
          const next = await api.getBriefing({ signal: controller.signal })
          if (controller.signal.aborted) return
          apply(next)
          setError('')
        })
      } catch (err) {
        if (controller.signal.aborted) return
        setError(err.message || 'Could not update the briefing. Retrying…')
        timer.id = setTimeout(poll, POLL_INTERVAL_MS)
      }
    }
    timer.id = setTimeout(poll, POLL_INTERVAL_MS)
    return () => {
      controller.abort()
      clearTimeout(timer.id)
    }
  }, [isOpen, requesting, state, enqueue, apply])

  return { isOpen, state, requesting, error, saves, completedIds, acknowledge, complete, retrySave: save, open, close, refresh }
}

export default useBriefing
