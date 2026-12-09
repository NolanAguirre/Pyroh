import { useCallback, useEffect, useRef, useState } from 'react'
import api from './api'

const REQUEST_KEY = 'harness.work-list.request'
const PREVIOUS_KEY = 'harness.work-list.previous'
const readRequest = () => {
  try {
    const value = JSON.parse(localStorage.getItem(REQUEST_KEY) || 'null')
    return value?.requestId && typeof value.prompt === 'string' ? value : null
  } catch { return null }
}

const useWorkList = ({ workspaceId, sourceUrl }) => {
  const [data, setData] = useState(null)
  const [submission, setSubmission] = useState(readRequest)
  const [job, setJob] = useState(null)
  const [error, setError] = useState('')
  const [listError, setListError] = useState('')
  const [sending, setSending] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [rejected, setRejected] = useState(false)
  const active = useRef(false)
  const inFlight = useRef(false)
  const revision = useRef(0)

  const refresh = useCallback(async () => {
    const current = ++revision.current
    try {
      const result = await api.list()
      if (active.current && current === revision.current) {
        setData(result)
        setListError('')
      }
    } catch (failure) {
      if (active.current && current === revision.current) setListError(failure.message)
    }
  }, [])

  useEffect(() => {
    active.current = true
    void refresh()
    return () => { active.current = false }
  }, [refresh])

  useEffect(() => {
    if (!submission || sending || rejected) return
    const controller = new AbortController()
    let timer
    const check = async () => {
      try {
        const result = await api.getRequest(submission.requestId, { signal: controller.signal })
        if (controller.signal.aborted) return
        setJob(result)
        setError('')
        if (result.status === 'running') timer = setTimeout(check, 2000)
        else {
          await refresh()
          if (controller.signal.aborted) return
          localStorage.setItem(PREVIOUS_KEY, result.id)
          localStorage.removeItem(REQUEST_KEY)
          setSubmission(null)
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.status === 404
          ? 'Request was not received. Retry to send the same request.' : failure.message)
      }
    }
    void check()
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [submission, sending, rejected, attempt, refresh])

  const submit = async prompt => {
    if (inFlight.current) return false
    inFlight.current = true
    setSending(true)
    setError('')
    setRejected(false)
    try {
      const input = submission || { requestId: crypto.randomUUID(), prompt: prompt.trim(), workspaceId, sourceUrl,
        previousRequestId: localStorage.getItem(PREVIOUS_KEY) || undefined }
      if (!input.prompt || input.prompt.length > 20000) throw new Error('Enter a request of up to 20,000 characters')
      // Save before sending so a lost response or closed window can reuse the same request.
      localStorage.setItem(REQUEST_KEY, JSON.stringify(input))
      setSubmission(input)
      if (!submission) setJob(null)
      const result = await api.submit(input)
      if (active.current) setJob(result)
      return true
    } catch (failure) {
      if (active.current) {
        setError(failure.message)
        setRejected(failure.status === 400)
      }
      return false
    } finally {
      inFlight.current = false
      if (active.current) setSending(false)
    }
  }

  const edit = () => {
    if (!rejected) return
    try { localStorage.removeItem(REQUEST_KEY) } catch { return }
    setSubmission(null)
    setRejected(false)
    setError('')
  }

  return { data, submission, job, error, listError, sending, rejected,
    locked: Boolean(submission) || sending, refresh, submit, edit,
    check: () => setAttempt(value => value + 1) }
}

export default useWorkList
