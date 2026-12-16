const { isDeepStrictEqual } = require('node:util')
const storage = require('./storage')
const client = require('./client')

const DEEPSEEK_CONCURRENCY = process.env.DEEPSEEK_CONCURRENCY || '32'

const requireId = id => {
  if (!client.validJobId(id)) throw new Error('Invalid DeepSeek job ID')
}

const load = id => {
  requireId(id)
  const record = storage.load(id)
  if (!record) return null
  const { request, result, failures, retryAt } = record
  if (request?.jobId !== id || !isDeepStrictEqual(client.payload(request), request) ||
    !Number.isSafeInteger(failures) || failures < 0 || !Number.isSafeInteger(retryAt) ||
    (result !== null && (!client.validResult(result, id, record.model) ||
      !Number.isSafeInteger(result.completedAt) || result.completedAt <= 0))) {
    throw new Error('Invalid saved DeepSeek job')
  }
  return record
}

const backoff = failures => Date.now() + Math.min(60000, 1000 * 2 ** Math.min(failures, 6))

const createQueue = ({ provider, enabled, wake }) => {
  if (!['runpod', 'self-hosted'].includes(provider)) throw new Error('Invalid DeepSeek provider')
  const concurrency = Number(DEEPSEEK_CONCURRENCY)
  if (!/^\d+$/.test(DEEPSEEK_CONCURRENCY) || !Number.isInteger(concurrency) || concurrency < 32 || concurrency > 64) {
    throw new Error('DEEPSEEK_CONCURRENCY must be an integer from 32 to 64')
  }

  // Only keep scheduling metadata resident. Transcripts stay on disk until a
  // slot opens, and an interrupted request is still a pending job on restart.
  const jobs = new Map()
  const active = new Map()
  const warnings = new Map()
  let release
  let interval
  let immediate
  let target
  let probe
  let ready = false
  let probeFailures = 0
  let probeAt = 0
  let lastStatus = 0
  let lastEnabled = false
  let dirty = true

  const warn = message => {
    if (Date.now() < warnings.get(message)) return
    warnings.set(message, Date.now() + 30000)
    process.stderr.write(`DeepSeek queue: ${message}\n`)
  }

  const remember = record => {
    const { request, result, retryAt, runId } = record
    jobs.set(request.jobId, { sourceId: request.sourceId, completed: !!result, retryAt, runId })
    dirty = true
  }

  const save = record => {
    storage.save(record)
    remember(record)
  }

  const open = () => {
    if (release) return
    release = storage.acquire()
    try {
      for (const id of storage.list()) {
        try {
          remember(load(id))
        } catch {
          jobs.set(id, { blocked: true })
          warn('Saved job unreadable, retained for recovery')
        }
      }
    } catch (error) {
      release()
      release = null
      jobs.clear()
      throw error
    }
  }

  const schedule = () => {
    if (!interval || immediate) return
    immediate = setImmediate(() => {
      immediate = null
      tick()
    })
  }

  const notify = () => {
    Promise.resolve().then(() => interval && wake()).catch(() => warn('Could not wake summary scheduler'))
  }

  const enqueue = input => {
    const request = client.payload(input)
    const { jobId } = request
    open()
    const existing = load(jobId)
    if (existing) {
      if (!isDeepStrictEqual(existing.request, request)) throw new Error('Conflicting DeepSeek job payload')
      remember(existing)
    } else {
      if (jobs.has(jobId)) throw new Error('Missing DeepSeek job file')
      save({ request, result: null, failures: 0, retryAt: 0, runId: null })
    }
    schedule()
    return { jobId, status: existing?.result ? 'completed' : 'queued' }
  }

  const result = id => {
    requireId(id)
    open()
    return load(id)?.result ?? null
  }

  const ack = id => {
    requireId(id)
    open()
    const record = load(id)
    if (!record && !jobs.has(id)) return
    if (!record?.result) throw new Error('Cannot acknowledge unfinished DeepSeek job')
    storage.remove(id)
    jobs.delete(id)
    dirty = true
    schedule()
  }

  const defer = (record, runId) => {
    const { request, failures } = record
    save({ request, result: null, failures: Math.min(failures + 1, 7), retryAt: backoff(failures), runId })
  }

  const retry = id => {
    requireId(id)
    open()
    const record = load(id)
    if (!record) throw new Error('Missing DeepSeek job')
    if (!record.result) return
    defer(record, record.runId)
    schedule()
  }

  const disconnect = () => {
    probe?.abort()
    probe = null
    for (const controller of active.values()) controller.abort()
    active.clear()
    ready = false
    probeFailures = 0
    probeAt = 0
    dirty = true
  }

  const checkHealth = async connection => {
    const controller = new AbortController()
    probe = controller
    try {
      await client.health(connection, controller.signal)
      if (controller.signal.aborted) return
      ready = true
      probeFailures = 0
    } catch {
      if (controller.signal.aborted) return
      probeAt = backoff(probeFailures++)
      warn('Worker unavailable, retrying')
    } finally {
      if (probe === controller) {
        probe = null
        schedule()
      }
    }
  }

  const dispatch = async (record, connection) => {
    const { request } = record
    const controller = new AbortController()
    active.set(request.sourceId, controller)
    dirty = true
    try {
      let value
      try {
        value = await client.summarize(connection, controller.signal, request)
      } catch {
        if (controller.signal.aborted) return
        ready = false
        defer(record, connection.runId)
        warn('Summary request failed, job retained for retry')
        return
      }
      if (controller.signal.aborted) return
      save({ ...record, result: value, model: value.model, runId: connection.runId })
      notify()
    } catch {
      warn('Job update failed, retrying from disk')
      const job = jobs.get(request.jobId)
      job.retryAt = backoff(record.failures)
      job.runId = connection.runId
    } finally {
      if (active.get(request.sourceId) === controller) {
        active.delete(request.sourceId)
        dirty = true
        schedule()
      }
    }
  }

  const pump = () => {
    if (!target || probe || Date.now() < probeAt || active.size >= concurrency) return
    const busy = new Set(active.keys())
    const started = Date.now()
    for (const [id, job] of jobs) {
      if (job.blocked || job.completed || busy.has(job.sourceId)) continue
      busy.add(job.sourceId)
      if (job.runId === target.runId && Date.now() < job.retryAt) continue
      if (!ready) {
        checkHealth(target)
        return
      }
      try {
        const record = load(id)
        if (record.result) {
          remember(record)
          notify()
          continue
        }
        // Yield during long batches so disablement and bridge rotation take
        // effect before the next group of requests goes out.
        if (active.size && Date.now() - started >= 50) {
          schedule()
          return
        }
        dispatch(record, target)
      } catch {
        job.retryAt = backoff(6)
        job.runId = target.runId
        warn('Could not load queued job, retrying')
      }
      if (active.size >= concurrency) return
    }
  }

  const publish = (allowed, runId) => {
    const updatedAt = Date.now()
    if (!dirty && updatedAt - lastStatus < 2000) return
    let completed = 0
    for (const job of jobs.values()) {
      if (job.completed) completed += 1
    }
    try {
      storage.status({ provider, model: client.model, concurrency, enabled: allowed, runId, pending: jobs.size - completed,
        active: active.size, completed, updatedAt })
      lastStatus = updatedAt
      dirty = false
    } catch {
      warn('Could not publish controller status')
    }
  }

  const tick = () => {
    let allowed = false
    let next = null
    try {
      allowed = enabled() === true
      next = client.endpoint(provider)
    } catch {
      warn('Cannot read worker configuration')
    }
    if (!client.sameEndpoint(target, next) || allowed !== lastEnabled) {
      disconnect()
      if (allowed) notify()
    }
    lastEnabled = allowed
    target = next
    if (allowed) pump()
    publish(allowed, target?.runId ?? null)
  }

  const start = () => {
    if (interval) return
    open()
    interval = setInterval(tick, 500)
    interval.unref()
    tick()
  }

  const stop = () => {
    if (!release) return
    clearInterval(interval)
    clearImmediate(immediate)
    interval = null
    immediate = null
    disconnect()
    target = null
    lastEnabled = false
    jobs.clear()
    release()
    release = null
  }

  return { start, stop, enqueue, result, ack, retry }
}

module.exports = { createQueue }
