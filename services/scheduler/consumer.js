import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { pollMs, registry } from './registry.js'
import { readState, saveState } from './state.js'

const iso = time => new Date(time).toISOString()

const execute = (job, scheduledAt) => new Promise((resolve, reject) => {
  const child = spawn(job.program, job.args, {
    env: { ...process.env, SCHEDULER_JOB_ID: job.id, SCHEDULER_SCHEDULED_AT: scheduledAt },
    stdio: ['ignore', 'inherit', 'inherit'],
    timeout: job.timeout,
    killSignal: 'SIGKILL'
  })
  child.once('error', reject)
  child.once('exit', (code, signal) => {
    if (code === 0) return resolve()
    if (child.killed) return reject(new Error(`Timed out after ${job.timeout / 60_000} minutes`))
    reject(new Error(signal ? `Stopped by ${signal}` : `Exited with code ${code}`))
  })
})

const run = async (state, job, entry, due) => {
  const scheduledAt = iso(due)
  const record = {
    scheduledAt, startedAt: iso(Date.now()), finishedAt: null, status: 'running', error: null
  }
  // Commit the claim before spawning. Never retry an uncertain external side effect.
  entry.lastRun = record
  saveState(state)
  console.log(record.startedAt, job.id, 'starting occurrence', scheduledAt)
  try {
    await execute(job, scheduledAt)
    record.status = 'succeeded'
  } catch (error) {
    record.status = 'failed'
    record.error = error.message
  }
  record.finishedAt = iso(Date.now())
  saveState(state)
  console.log(record.finishedAt, job.id, record.status, record.error || '')
}

const check = async now => {
  const state = readState()
  state.checkedAt = iso(now)
  const pending = []
  for (const job of registry) {
    const entry = state.jobs[job.id] ??= {}
    if (entry.lastRun?.status === 'running') {
      entry.lastRun.status = 'interrupted'
      entry.lastRun.error = 'The worker stopped before recording a result. Check the program before retrying.'
    }
    const { due } = job.occurrences(entry, now)
    entry.cursor = Math.max(now, entry.cursor ?? now)
    if (due !== null) pending.push(run(state, job, entry, due))
  }
  saveState(state)
  await Promise.all(pending)
}

const started = Date.now()
const nextPoll = (Math.floor(started / pollMs) + 1) * pollMs
await check(started)
// s6 relaunches the consumer on exit, reloading the registry and environment.
await delay(Math.max(0, nextPoll - Date.now()))
