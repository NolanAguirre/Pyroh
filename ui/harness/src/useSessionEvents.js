import { useRouteRevision } from './common/workspaceApi'
import { useEffect, useRef, useState } from 'react'
import api from './api'

// Subscribe to a session's SSE stream. Returns the accumulated transcript
// events, the live session record, its runs, and pending questions.
const useSessionEvents = (sessionId) => {
  const revision = useRouteRevision(sessionId)
  const [events, setEvents] = useState([])
  const [session, setSession] = useState(null)
  const [runs, setRuns] = useState([])
  const [children, setChildren] = useState([])
  const [queuedMessages, setQueuedMessages] = useState([])
  const [submissions, setSubmissions] = useState([])
  const [questions, setQuestions] = useState([])
  const [connected, setConnected] = useState(false)
  const [loadError, setLoadError] = useState(null)
  const sourceRef = useRef(null)

  useEffect(() => {
    setEvents([])
    setSession(null)
    setRuns([])
    setQuestions([])
    setChildren([])
    setQueuedMessages([])
    setSubmissions([])
    setConnected(false)
    setLoadError(null)
    if (!sessionId) return undefined

    const source = new EventSource(api.eventsUrl(sessionId))
    sourceRef.current = source
    let queuedEvents = []
    let flushTimer = null
    let lastOffset = 0
    const flushEvents = () => {
      clearTimeout(flushTimer)
      flushTimer = null
      if (!queuedEvents.length) return
      const batch = queuedEvents
      queuedEvents = []
      setEvents(prev => [...prev, ...batch])
    }

    source.addEventListener('event', (e) => {
      const offset = Number(e.lastEventId)
      if (offset && offset <= lastOffset) return
      const raw = JSON.parse(e.data)
      const event = raw.session ? { ...raw, session: api.adoptSession(sessionId, raw.session) } : raw
      if (!event.eventId && !event.id && e.lastEventId) event.eventId = `${sessionId}:${e.lastEventId}`
      if (offset) lastOffset = offset
      queuedEvents.push(event)
      if (flushTimer === null) flushTimer = setTimeout(flushEvents, 32)
    })
    source.addEventListener('reset', () => {
      clearTimeout(flushTimer)
      flushTimer = null
      queuedEvents = []
      lastOffset = 0
      setEvents([])
    })
    const lifecycleIds = new Set()
    source.addEventListener('lifecycle', (e) => {
      const snapshot = JSON.parse(e.data)
      const event = snapshot.event
      if (event?.version !== 1 || lifecycleIds.has(event.eventId)) return
      lifecycleIds.add(event.eventId)
      if (lifecycleIds.size > 1000) lifecycleIds.delete(lifecycleIds.values().next().value)
      // The server reads current disk state after NATS delivery, including when
      // a delayed terminal event arrives after a continuation has already begun.
      setSession(api.adoptSession(sessionId, snapshot.session))
      setRuns(snapshot.runs)
      if (event.type !== 'started') flushEvents()
    })
    source.addEventListener('session', (e) => setSession(api.adoptSession(sessionId, JSON.parse(e.data))))
    source.addEventListener('runs', (e) => setRuns(JSON.parse(e.data)))
    source.addEventListener('queuedMessages', (e) => setQueuedMessages(JSON.parse(e.data)))
    source.addEventListener('submissions', (e) => setSubmissions(
      JSON.parse(e.data).map((submission) => api.adoptSubmission(sessionId, submission)),
    ))
    source.addEventListener('children', (e) => setChildren(JSON.parse(e.data).map(child => {
      const tagged = api.adoptSession(sessionId, { id: child.sessionId, workspaceId: child.workspaceId })
      return { ...child, sessionId: tagged.id, workspaceId: tagged.workspaceId }
    })))
    source.addEventListener('questions', (e) => {
      const snapshot = JSON.parse(e.data)
      setQuestions(previous => {
        const settled = new Map(previous.filter(q => q.status !== 'pending').map(q => [q.id, q]))
        // An older SSE snapshot must not reopen a question just answered here.
        return snapshot.map(q => q.status === 'pending' ? settled.get(q.id) || q : q)
      })
    })
    source.addEventListener('ready', () => {
      flushEvents()
      setConnected(true)
    })
    source.onerror = () => {
      setConnected(false)
      setLoadError(source.readyState === EventSource.CLOSED ? 'Could not load the session.' : 'Reconnecting to the session…')
    }

    return () => {
      clearTimeout(flushTimer)
      source.close()
      sourceRef.current = null
    }
  }, [sessionId, revision])

  const pendingQuestions = questions.filter((q) => q.status === 'pending')

  const answerQuestion = async (qid, value) => {
    const result = await api.answerQuestion(sessionId, qid, value)
    setQuestions(previous => previous.map(q => q.id === qid
      ? { ...q, status: 'answered', answer: result.answer } : q))
    return result
  }

  const updateRunAfter = async (prompt, revision) => {
    const { session: saved } = await api.updateRunAfter(sessionId, { prompt, revision })
    // A newer edit or the start of the run may already have arrived over SSE.
    setSession(current => {
      if (current && (current.status !== 'queued' || (current.runAfter?.revision ?? null) !== revision)) return current
      return saved
    })
  }

  return { events, session, runs, children, queuedMessages, submissions, questions, pendingQuestions, answerQuestion, updateRunAfter, connected, loadError }
}

export default useSessionEvents
