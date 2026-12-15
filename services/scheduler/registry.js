import { jobs } from './jobs.js'
import { createSchedule } from './schedule.js'

const POLL_MINUTES = Number(process.env.POLL_MINUTES ?? 60)
if (!Number.isInteger(POLL_MINUTES) || POLL_MINUTES < 1 || POLL_MINUTES > 1440) {
  throw new Error('POLL_MINUTES must be between 1 and 1440')
}

export const pollMinutes = POLL_MINUTES
export const pollMs = pollMinutes * 60_000

const ids = new Set()
export const registry = jobs.map(job => {
  const { id, name, description, program, args = [], timeoutMinutes = 60 } = job
  if (!id || !/^[a-z0-9-]+$/.test(id) || ids.has(id) || !name || !description || !program) {
    throw new Error(`Invalid or duplicate job: ${id}`)
  }
  ids.add(id)
  if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string')) {
    throw new Error(`Expected an argument list for ${id}`)
  }
  if (!Number.isInteger(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > 35791) {
    throw new Error(`Invalid timeout for ${id}`)
  }
  const schedule = createSchedule(job.schedule)
  const enabled = job.enabled !== false
  const command = [program, ...args].map(arg => /^[\w./:@=-]+$/.test(arg) ? arg : JSON.stringify(arg)).join(' ')

  // New calendar jobs start within the current polling window. Once and interval
  // jobs have explicit start dates, so those can catch up on their first check.
  const occurrences = (entry, now) => {
    const explicit = ['once', 'interval'].includes(job.schedule.type)
    const cursor = entry?.cursor ?? (explicit ? -Infinity : now - pollMs)
    const latest = schedule.latest(now)
    const due = enabled && latest !== null && latest > cursor ? latest : null
    const next = enabled ? due ?? schedule.next(Math.max(now, cursor)) : null
    return { due, next }
  }
  return {
    id, name, description, program, args, command, enabled, occurrences,
    schedule: schedule.label,
    timeout: timeoutMinutes * 60_000,
    disabledReason: enabled ? null : job.disabledReason || 'Disabled in jobs.js'
  }
})
