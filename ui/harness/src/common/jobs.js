export const DEFAULT_JOB_LIST_LIMIT = 20
export const MAX_JOB_LIST_LIMIT = 100

export const isActiveJob = ({ status }) => status === 'running' || status === 'awaiting_input' || status === 'subagent'

// Match the session index when combining job lists from multiple machines.
export const jobPriority = job => {
  if (isActiveJob(job)) return 0
  return !job.status || job.status === 'idle' ? 2 : 1
}
