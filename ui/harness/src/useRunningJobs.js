import { startTransition, useCallback, useEffect, useRef, useState } from 'react'
import api from './api'

const sameJob = (a, b) => a.id === b.id
  && a.workspaceId === b.workspaceId
  && a.name === b.name
  && a.provider === b.provider
  && a.model === b.model
  && a.status === b.status
  && a.updatedAt === b.updatedAt
  && a.createdAt === b.createdAt
  && a.cwd === b.cwd

const reconcileJobs = (previous, next) => {
  if (previous.length === next.length && next.every((item, index) => sameJob(previous[index], item))) {
    return previous
  }
  const byId = new Map(previous.map(item => [item.id, item]))
  return next.map(item => {
    const old = byId.get(item.id)
    return old && sameJob(old, item) ? old : item
  })
}

// The jobs query prioritizes active and other non-idle sessions before limiting.
const useRunningJobs = limit => {
  const [runningJobs, setRunningJobs] = useState([])
  const [jobsStatus, setJobsStatus] = useState('loading')
  const inFlight = useRef(null)

  const loadRunningJobs = useCallback(() => {
    if (inFlight.current) return inFlight.current.promise
    const controller = new AbortController()
    const { signal } = controller
    const promise = api.listSessions(null, false, {
      orderBy: 'updatedAt',
      order: 'desc',
      limit,
      signal,
      fields: 'jobs',
    })
      .then(({ sessions }) => {
        if (signal.aborted) return
        startTransition(() => {
          setRunningJobs(prev => reconcileJobs(prev, sessions))
          setJobsStatus('ready')
        })
      })
      .catch(() => {
        if (!signal.aborted) setJobsStatus('failed')
      })
      .finally(() => {
        if (!signal.aborted) inFlight.current = null
      })
    inFlight.current = { controller, promise }
    return promise
  }, [limit])

  useEffect(() => {
    loadRunningJobs()
    return () => {
      inFlight.current?.controller.abort()
      inFlight.current = null
    }
  }, [loadRunningJobs])

  return { runningJobs: runningJobs.length > limit ? runningJobs.slice(0, limit) : runningJobs, jobsStatus, loadRunningJobs }
}

export default useRunningJobs
