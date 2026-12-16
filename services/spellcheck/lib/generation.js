const fs = require('fs')
const path = require('path')
const { randomUUID } = require('crypto')
const remote = require('./remote')

const QUEUE_DIR = process.env.QUEUE_DIR
const GENERATION_TIMEOUT_SECONDS = Number(process.env.GENERATION_TIMEOUT_SECONDS || 900)
const GENERATION_MAX_NEW_TOKENS = Number(process.env.GENERATION_MAX_NEW_TOKENS || 16384)
const RETENTION_MS = 24 * 60 * 60 * 1000
const TRANSIENT_RETENTION_MS = 60 * 1000
const JOB_ID = /^generate__(?:transient__)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MAX_REMOTE_ACTIVE = 8
const MAX_REMOTE_JOBS = 4096
const MAX_REMOTE_JOB_BYTES = 8 * 1024 * 1024
const MAX_REMOTE_CACHE_BYTES = 128 * 1024 * 1024
const remoteDeadlines = new Map()
const remoteResults = new Map()
let remoteResultBytes = 0

if (!Number.isSafeInteger(GENERATION_TIMEOUT_SECONDS) || GENERATION_TIMEOUT_SECONDS < 1) {
  throw new Error('GENERATION_TIMEOUT_SECONDS must be a positive integer')
}
if (!Number.isSafeInteger(GENERATION_MAX_NEW_TOKENS) || GENERATION_MAX_NEW_TOKENS < 1) {
  throw new Error('GENERATION_MAX_NEW_TOKENS must be a positive integer')
}

const requireQueueDir = () => {
  if (!QUEUE_DIR) throw new Error('QUEUE_DIR is not set')
  return QUEUE_DIR
}

const isGenerationId = (id) => typeof id === 'string' && JOB_ID.test(id)

// Keep the retention policy in the filename so cleanup survives restarts
// without reading every prompt and result on each sweep.
const retentionMs = (id) => id.startsWith('generate__transient__') ? TRANSIENT_RETENTION_MS : RETENTION_MS

const validateGeneration = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be an object'
  if (body.transient !== undefined && typeof body.transient !== 'boolean') return 'transient must be a boolean'
  const { messages, max_new_tokens: maxNewTokens, timeout_seconds: timeoutSeconds } = body
  if (!Array.isArray(messages) || !messages.length || messages.length > 128) {
    return 'messages must contain 1 to 128 messages'
  }
  for (const [index, message] of messages.entries()) {
    if (!message || !['system', 'user', 'assistant'].includes(message.role)) {
      return 'each message must have a system, user or assistant role'
    }
    if (typeof message.content !== 'string' || !message.content.trim()) {
      return 'each message must have nonempty string content'
    }
    if (message.role === 'system' && index !== 0) return 'system messages must be first'
  }
  if (messages.at(-1).role !== 'user') return 'the last message must have the user role'
  if (maxNewTokens !== undefined && (!Number.isSafeInteger(maxNewTokens) || maxNewTokens < 1 || maxNewTokens > GENERATION_MAX_NEW_TOKENS)) {
    return `max_new_tokens must be an integer from 1 to ${GENERATION_MAX_NEW_TOKENS}`
  }
  if (timeoutSeconds !== undefined && (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > GENERATION_TIMEOUT_SECONDS)) {
    return `timeout_seconds must be an integer from 1 to ${GENERATION_TIMEOUT_SECONDS}`
  }
  return null
}

const sweepRemoteResults = () => {
  const now = Date.now()
  for (const [id, entry] of remoteResults) {
    if (entry.expiresAt > now) continue
    remoteResultBytes -= entry.data.length
    remoteResults.delete(id)
  }
}

const runRemoteGeneration = async (id, messages, maxNewTokens, timeoutMs, deadline) => {
  let data
  try {
    const output = await remote.generate(messages, maxNewTokens, timeoutMs)
    if (Date.now() >= deadline) throw new Error('Generation exceeded its overall timeout')
    const text = typeof output === 'string' ? output.trim() : ''
    if (!text) throw new Error('Harness run returned no text')
    const result = { text, model: remote.model, provider: remote.provider, max_new_tokens: maxNewTokens }
    data = Buffer.from(JSON.stringify({ id, state: 'done', result }))
    if (data.length > MAX_REMOTE_JOB_BYTES) throw new Error('Generation result exceeds the size limit')
  } catch (error) {
    const message = Date.now() >= deadline ? 'Generation exceeded its overall timeout' : error?.message || 'Generation failed'
    data = Buffer.from(JSON.stringify({ id, state: 'failed', error: String(message).slice(0, 4096) }))
  }
  remoteDeadlines.delete(id)
  remoteResults.set(id, { data, expiresAt: Date.now() + retentionMs(id) })
  remoteResultBytes += data.length
}

const startRemoteGeneration = (id, messages, maxNewTokens, timeoutMs) => {
  sweepRemoteResults()
  // Reserve space before starting so every accepted job can keep its result.
  const active = remoteDeadlines.size
  if (active >= MAX_REMOTE_ACTIVE || active + remoteResults.size >= MAX_REMOTE_JOBS ||
      remoteResultBytes + (active + 1) * MAX_REMOTE_JOB_BYTES > MAX_REMOTE_CACHE_BYTES) {
    const error = new Error('Generation service is at capacity')
    error.code = 'GENERATION_BUSY'
    throw error
  }
  const deadline = Date.now() + timeoutMs
  remoteDeadlines.set(id, deadline)
  void runRemoteGeneration(id, messages, maxNewTokens, timeoutMs, deadline)
  return { id, state: 'pending' }
}

const enqueueGeneration = async ({ messages, max_new_tokens: maxNewTokens, timeout_seconds: timeoutSeconds, transient }) => {
  const id = `generate__${transient ? 'transient__' : ''}${randomUUID()}`
  const prompt = messages.map(({ role, content }) => ({ role, content }))
  const timeoutMs = (timeoutSeconds ?? GENERATION_TIMEOUT_SECONDS) * 1000
  if (remote.enabled) return startRemoteGeneration(id, prompt, maxNewTokens ?? GENERATION_MAX_NEW_TOKENS, timeoutMs)

  const queueDir = requireQueueDir()
  const now = Date.now()
  const descriptor = {
    id,
    type: 'generate',
    messages: prompt,
    max_new_tokens: maxNewTokens ?? null,
    enqueued_at: new Date(now).toISOString(),
    expires_at: new Date(now + timeoutMs).toISOString(),
  }
  const temporary = path.join(queueDir, 'tmp', `${id}.json.tmp`)
  await fs.promises.mkdir(path.dirname(temporary), { recursive: true })
  await fs.promises.mkdir(path.join(queueDir, 'pending'), { recursive: true })
  try {
    await fs.promises.writeFile(temporary, JSON.stringify(descriptor), { mode: 0o660, flag: 'wx' })
    await fs.promises.rename(temporary, path.join(queueDir, 'pending', `${id}.json`))
  } finally {
    await fs.promises.unlink(temporary).catch(() => {})
  }
  return { id, state: 'pending' }
}

const readGeneration = async (id) => {
  if (!isGenerationId(id)) throw new Error('Invalid generation job id')
  if (remote.enabled) {
    sweepRemoteResults()
    const entry = remoteResults.get(id)
    if (entry) return JSON.parse(entry.data.toString('utf8'))
    const deadline = remoteDeadlines.get(id)
    if (deadline === undefined) return null
    if (Date.now() >= deadline) return { id, state: 'failed', error: 'Generation exceeded its overall timeout' }
    return { id, state: 'processing' }
  }
  const queueDir = requireQueueDir()
  // Follow the order of queue moves so a transition cannot hide a job.
  for (const state of ['pending', 'processing', 'done', 'failed']) {
    let raw
    try {
      raw = await fs.promises.readFile(path.join(queueDir, state, `${id}.json`), 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    const job = JSON.parse(raw)
    if (state === 'failed' || job.result?.error) {
      return { id, state: 'failed', error: job.result?.error || 'Generation consumer failed before writing a result' }
    }
    if (state === 'done') {
      if (typeof job.result?.text !== 'string') return { id, state: 'failed', error: 'Generation returned no text' }
      return { id, state, result: job.result }
    }
    if (Date.parse(job.expires_at) <= Date.now()) {
      return { id, state: 'failed', error: 'Generation exceeded its overall timeout' }
    }
    return { id, state }
  }
  return null
}

const sweepGenerations = async () => {
  if (remote.enabled) return sweepRemoteResults()
  const queueDir = requireQueueDir()
  const now = Date.now()
  for (const state of ['done', 'failed']) {
    const dir = path.join(queueDir, state)
    const names = await fs.promises.readdir(dir).catch((error) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const name of names) {
      if (!name.endsWith('.json') || !isGenerationId(name.slice(0, -5))) continue
      const file = path.join(dir, name)
      try {
        if ((await fs.promises.stat(file)).mtimeMs < now - retentionMs(name)) await fs.promises.unlink(file)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
  }
}

module.exports = { enqueueGeneration, readGeneration, validateGeneration, isGenerationId, sweepGenerations }
