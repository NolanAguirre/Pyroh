import { pollMinutes, registry } from '../registry.js'
import { readState } from '../state.js'

export const listJobs = (req, res) => {
  const state = readState()
  const now = Date.now()
  const jobs = registry.map(job => {
    const { id, name, description, enabled, disabledReason, schedule, command } = job
    const entry = state.jobs[id]
    const { next } = job.occurrences(entry, now)
    return {
      id, name, description, enabled, disabledReason, schedule, command,
      nextRunAt: next === null ? null : new Date(next).toISOString(),
      lastRun: entry?.lastRun ?? null
    }
  })
  res.set('Cache-Control', 'no-store').json({ checkedAt: state.checkedAt, pollMinutes, jobs })
}
