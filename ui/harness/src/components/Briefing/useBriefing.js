import { useCallback, useEffect, useRef, useState } from 'react'
import api from '../../api'

const POLL_INTERVAL_MS = 3000

const useBriefing = () => {
  const [isOpen, setIsOpen] = useState(false)
  const [state, setState] = useState(null)
  const [requesting, setRequesting] = useState(false)
  const [error, setError] = useState('')
  const busy = useRef(false)
  const revision = useRef(0)

  // Generation is requested only by an open or refresh click, never an effect.
  const refresh = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    revision.current += 1
    setRequesting(true)
    setError('')
    try {
      setState(await api.requestBriefing())
    } catch (err) {
      setError(err.message || 'Could not request a briefing. Try Refresh briefing.')
    } finally {
      busy.current = false
      setRequesting(false)
    }
  }, [])

  const open = useCallback(() => {
    setIsOpen(true)
    refresh()
  }, [refresh])

  const close = useCallback(() => setIsOpen(false), [])

  useEffect(() => {
    if (!isOpen || requesting || !state?.pending) return
    const controller = new AbortController()
    const currentRevision = revision.current
    const timer = { id: null }
    const poll = async () => {
      try {
        const next = await api.getBriefing({ signal: controller.signal })
        if (controller.signal.aborted || currentRevision !== revision.current) return
        setState(next)
        setError('')
      } catch (err) {
        if (controller.signal.aborted || currentRevision !== revision.current) return
        setError(err.message || 'Could not update the briefing. Retrying…')
        timer.id = setTimeout(poll, POLL_INTERVAL_MS)
      }
    }
    timer.id = setTimeout(poll, POLL_INTERVAL_MS)
    return () => {
      controller.abort()
      clearTimeout(timer.id)
    }
  }, [isOpen, requesting, state])

  return { isOpen, state, requesting, error, open, close, refresh }
}

export default useBriefing
