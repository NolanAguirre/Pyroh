import { useCallback, useEffect, useRef, useState } from 'react'
import api from './api'

const JOB_LIST_LIMIT = 20

export const ACTIVE_JOB = (session) => session.status === 'running' || session.status === 'awaiting_input' || session.status === 'subagent'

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

// Active jobs across all workspaces, filled up with recent chats.
const useRunningJobs = () => {
  const [runningJobs, setRunningJobs] = useState([])
  const inFlight = useRef(null)

  const loadRunningJobs = useCallback(() => {
    if (inFlight.current) return inFlight.current
    inFlight.current = Promise.all([
      api.listSessions(null, false, {
        orderBy: 'updatedAt',
        order: 'desc',
        active: true,
        limit: JOB_LIST_LIMIT,
        fields: 'jobs',
      }),
      api.listSessions(null, false, {
        orderBy: 'updatedAt',
        order: 'desc',
        active: false,
        limit: JOB_LIST_LIMIT,
        fields: 'jobs',
      }),
    ])
      .then(([{ sessions: activeJobs }, { sessions: recentChats }]) => {
        if (activeJobs.length >= JOB_LIST_LIMIT) {
          setRunningJobs(prev => reconcileJobs(prev, activeJobs.slice(0, JOB_LIST_LIMIT)))
          return
        }
        const activeIds = new Set(activeJobs.map(job => job.id))
        const fill = recentChats.filter(job => !activeIds.has(job.id)).slice(0, JOB_LIST_LIMIT - activeJobs.length)
        const lastInteraction = (job) => job.updatedAt || job.createdAt || 0
        const byRecent = (a, b) => lastInteraction(b) - lastInteraction(a) || a.id.localeCompare(b.id)
        const merged = [...activeJobs, ...fill].sort(byRecent)
        setRunningJobs(prev => reconcileJobs(prev, merged))
      })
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
