// A wake during a pass guarantees another pass. Only a failed pass or an
// explicit due time schedules a timer. Durable work remains with each job.
const createLifecycleJobs = () => {
  const jobs = new Map()
  let stopped = false
  const register = (name, task) => {
    let scheduled
    let running = false
    let pending = false
    let timer
    let due
    let backoff = 250
    const retryAt = at => {
      if (stopped || !Number.isFinite(at) || (timer && due <= at)) return
      clearTimeout(timer)
      due = at
      timer = setTimeout(() => {
        timer = null
        wake()
      }, Math.max(1, Math.min(2147483647, at - Date.now())))
      timer.unref()
    }
    const run = async () => {
      scheduled = null
      if (stopped) return
      pending = false
      running = true
      try {
        await task(retryAt)
        backoff = 250
      } catch (error) {
        process.stderr.write(`${name}: ${error.message}\n`)
        retryAt(Date.now() + backoff)
        backoff = Math.min(30000, backoff * 2)
      } finally {
        running = false
        if (pending) wake()
      }
    }
    const wake = () => {
      if (stopped) return
      pending = true
      if (!running && !scheduled) scheduled = setImmediate(run)
    }
    jobs.set(name, { wake, stop: () => {
      clearImmediate(scheduled)
      clearTimeout(timer)
    } })
    return wake
  }
  const wake = name => jobs.get(name)?.wake()
  const recover = () => {
    for (const job of jobs.values()) job.wake()
  }
  const stop = () => {
    stopped = true
    for (const job of jobs.values()) job.stop()
    jobs.clear()
  }
  return { register, wake, recover, stop }
}

module.exports = { createLifecycleJobs }
