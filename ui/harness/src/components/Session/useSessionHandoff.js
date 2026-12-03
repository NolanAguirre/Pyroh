import { useEffect, useState } from 'react'

const pendingHandoffs = new Map()
const storageKey = (sessionId) => `harness.handoff.${sessionId}`

const readHandoff = (sessionId) => {
  if (pendingHandoffs.has(sessionId)) return pendingHandoffs.get(sessionId)
  try {
    return sessionStorage.getItem(storageKey(sessionId)) || null
  } catch {
    return null
  }
}

const saveHandoff = (sessionId, runId) => {
  if (runId) pendingHandoffs.set(sessionId, runId)
  else pendingHandoffs.delete(sessionId)
  try {
    if (runId) sessionStorage.setItem(storageKey(sessionId), runId)
    else sessionStorage.removeItem(storageKey(sessionId))
  } catch {
    // The in-memory entry survives session navigation when storage is unavailable.
  }
}

export const clearHandoff = (sessionId) => saveHandoff(sessionId, null)

const useSessionHandoff = ({ sessionId, events, runs, onCreated }) => {
  const [runId, setRunId] = useState(() => readHandoff(sessionId))

  useEffect(() => {
    if (!runId) return
    const handoff = events.find((event) => event.type === 'handoff' && event.runId === runId && event.session?.id)
    const run = runs.find((item) => item.id === runId)
    if (!handoff && !['error', 'interrupted', 'cancelled'].includes(run?.status)) return
    saveHandoff(sessionId, null)
    setRunId(null)
    if (handoff) onCreated?.(handoff.session)
  }, [sessionId, events, runs, runId, onCreated])

  return (targetSessionId, targetRunId) => {
    // Save on the summarizer's session before SessionView remounts there.
    saveHandoff(targetSessionId, targetRunId)
    if (targetSessionId === sessionId) setRunId(targetRunId)
  }
}

export default useSessionHandoff
