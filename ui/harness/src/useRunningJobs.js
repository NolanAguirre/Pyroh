import { useCallback, useEffect, useRef, useState } from 'react'
import api from './api'

const JOB_LIST_LIMIT = 20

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
const useRunningJobs = () => {
  const [runningJobs, setRunningJobs] = useState([])
  const inFlight = useRef(null)

  const loadRunningJobs = useCallback(() => {
    if (inFlight.current) return inFlight.current
    inFlight.current = api.listSessions(null, false, {
      orderBy: 'updatedAt',
      order: 'desc',
      limit: JOB_LIST_LIMIT,
      fields: 'jobs',
    })
      .then(({ sessions }) => setRunningJobs(prev => reconcileJobs(prev, sessions)))
      .catch(() => {})
      .finally(() => { inFlight.current = null })
    return inFlight.current
  }, [])

  useEffect(() => {
    loadRunningJobs()
  }, [loadRunningJobs])

  return { runningJobs, loadRunningJobs }
}

export default useRunningJobs
