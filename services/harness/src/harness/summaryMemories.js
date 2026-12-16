const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const config = require('../config')
const paths = require('../store/paths')
const workspaceStore = require('../store/workspaceStore')
const { ensureDir, readJson, writeJson } = require('../store/jsonFile')

// The session summarizer already reads each source transcript once. It ends
// every reply with memory operations, so memories cost no second transcript
// pass. Harness owns ids, ordering and delivery to the memory service.
const MARKER = '<<<MEMORY_OPS>>>'
const MARKER_LINE = /^[ \t]*<<<MEMORY_OPS>>>[ \t]*$/gm
const KEY = /^[a-z0-9][a-z0-9-]{0,63}$/
const MAX_OPS = 20
const MAX_TITLE = 256
const MAX_CONTENT = 6000
const MAX_EVIDENCE = 1000
const MAX_LISTED = 200
const MAX_RUNS = 50
const DRAIN_LIMIT = 25
const REQUEST_TIMEOUT = 20000
const RETRY_DELAY = 60000
// The memory service rejected the record itself. Retrying cannot succeed.
const PERMANENT = [400, 413, 422]
let retryAt = 0

const INSTRUCTION = `MEMORY OPERATIONS
This block is required in addition to the summary. After the summary, write one line containing only ${MARKER}, then a JSON array of operations on this source's durable memories, and nothing after it. Use [] when nothing changes. Harness removes the block from the published summary and applies the operations.
A memory is something worth carrying into future sessions: operator preferences and corrections, project conventions, decisions and their reasons, recurring pitfalls, and facts about the codebase or environment that were expensive to discover. Skip anything that only mattered for this one task, anything obvious from reading the code, and anything the transcript does not support. Word unconfirmed transcript claims as reported, not as fact.
{"op":"upsert","key":"short-stable-slug","title":"...","content":"...","evidence":"..."} creates the memory for a new key, or replaces the whole memory for an existing key. Keys are lowercase letters, digits and hyphens. Content must stand on its own without the transcript. Evidence is a run ID, event byte reference, or brief quote.
{"op":"delete","key":"..."} retires a memory the conversation has since contradicted or made obsolete.
Keep one fact per memory. Reuse an existing key to correct or extend that memory instead of adding a near duplicate. Emit operations only for what changed since your previous reply.`

// No switch of its own: the summarizer pump only runs while the Briefing agents
// setting is on, and that pump is the only caller.
const enabled = () => Boolean(config.memoryUrl)

const dir = () => path.join(paths.workspaceDir(workspaceStore.SYSTEM_WORKSPACE_ID, config.writeDir), 'summary-memories')
const pendingDir = () => path.join(dir(), 'pending')
const stateFile = sourceId => path.join(dir(), `${sourceId}.json`)
const logFile = sourceId => path.join(dir(), `${sourceId}.log.jsonl`)

const load = sourceId => readJson(stateFile(sourceId), null) ||
  { version: 1, sourceSessionId: sourceId, keys: {}, outbox: [], runs: [], lastError: null }

// Append-only audit trail. The memory service keeps only the latest content,
// so this is the record of what was written, replaced, retired or refused.
const log = (sourceId, entries) => {
  if (!entries.length) return
  ensureDir(dir())
  fs.appendFileSync(logFile(sourceId), entries.map(entry => `${JSON.stringify(entry)}\n`).join(''), { mode: 0o600 })
}

// Stable per source and key, so a repeated create cannot duplicate a memory.
const memoryId = (sourceId, key) =>
  `m_${crypto.createHash('sha256').update(`${sourceId}\n${key}`).digest('hex').slice(0, 24)}`

const oneLine = text => text.replace(/\s+/g, ' ').trim()

const instruction = sourceId => {
  if (!enabled()) return ''
  const listed = Object.entries(load(sourceId).keys)
    .filter(([, entry]) => entry.status === 'active')
    .slice(-MAX_LISTED)
    .map(([key, entry]) => `- ${key}: ${entry.title}`)
  return `\n\n${INSTRUCTION}\nExisting memory keys for this source:\n${listed.join('\n') || 'none'}`
}

// Always strip the block, even when writes are off: a thread that was told to
// emit operations keeps doing so, and they must not reach published summaries.
// Only a marker on its own line counts, so a summary may mention the marker.
const split = (result, { requireMemory = false } = {}) => {
  let at = -1
  let end = -1
  for (const match of result.matchAll(MARKER_LINE)) {
    if (requireMemory && at >= 0) return { text: '', ops: null, error: 'multiple memory blocks' }
    at = match.index
    end = match.index + match[0].length
  }
  if (at < 0) return { text: result.trim(), ops: null, error: null }
  const text = result.slice(0, at).trim()
  const block = result.slice(end).trim()
  const raw = requireMemory ? block : block.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '') || '[]'
  try {
    const ops = JSON.parse(raw)
    if (!Array.isArray(ops)) throw new Error('memory operations must be a JSON array')
    return { text, ops, error: null }
  } catch (err) {
    return { text, ops: null, error: err.message || String(err), raw: raw.slice(0, 2000) }
  }
}

const normalize = (op, keys) => {
  if (!op || typeof op !== 'object' || Array.isArray(op)) return { error: 'operation must be an object' }
  const key = typeof op.key === 'string' ? op.key.trim().toLowerCase() : ''
  if (!KEY.test(key)) return { error: 'key must be 1 to 64 lowercase letters, digits or hyphens' }
  if (op.op === 'delete') {
    return keys[key]?.status === 'active' ? { op: 'delete', key } : { key, error: 'delete for a key with no active memory' }
  }
  if (op.op !== 'upsert') return { key, error: 'op must be upsert or delete' }
  if (typeof op.title !== 'string' || !op.title.trim()) return { key, error: 'title is required' }
  if (typeof op.content !== 'string' || !op.content.trim()) return { key, error: 'content is required' }
  if (op.content.trim().length > MAX_CONTENT) return { key, error: `content exceeds ${MAX_CONTENT} characters` }
  if (op.evidence != null && typeof op.evidence !== 'string') return { key, error: 'evidence must be a string' }
  return {
    op: 'upsert',
    key,
    title: oneLine(op.title).slice(0, MAX_TITLE),
    content: op.content.trim(),
    evidence: op.evidence?.trim() ? op.evidence.trim().slice(0, MAX_EVIDENCE) : null,
  }
}

// Queue one settled summary run's operations. Call before the summary state
// advances: a crash in between repeats this call, and the run id makes the
// repeat a no-op. Synchronous so it can run inside the source lock.
const record = (sourceId, memorySessionId, run, batchId, output, { requireMemory = false } = {}) => {
  if (!enabled() && !requireMemory) return
  const state = load(sourceId)
  if (state.runs.includes(run.id)) return
  const base = { ts: Date.now(), runId: run.id, batchId }
  const entries = []
  let queued = 0
  let rejected = 0
  for (const [index, input] of (output.ops || []).entries()) {
    const op = index < MAX_OPS ? normalize(input, state.keys) : { error: `more than ${MAX_OPS} operations in one batch` }
    if (op.error) {
      // Reject the entire remote batch before saving any of its operations.
      if (requireMemory) return false
      rejected += 1
      entries.push({ ...base, event: 'rejected', key: op.key, detail: op.error, input: JSON.stringify(input).slice(0, 2000) })
      continue
    }
    const id = memoryId(sourceId, op.key)
    queued += 1
    state.outbox.push({ ...op, id, memorySessionId, runId: run.id, batchId, attempts: 0, queuedAt: base.ts })
    // Key status is the summarizer's intent. Delivery is tracked by appliedAt.
    state.keys[op.key] = op.op === 'delete'
      ? { ...state.keys[op.key], status: 'deleted', updatedAt: base.ts, appliedAt: null }
      : { id, title: op.title, status: 'active', updatedAt: base.ts, appliedAt: null }
    entries.push({ ...base, event: 'queued', ...op, id })
  }
  if (!enabled()) return
  entries.unshift({ ...base, event: 'batch', queued, rejected,
    ...(output.error ? { problem: 'unparsable memory block', detail: output.error, raw: output.raw }
      : output.ops ? {} : { problem: 'no memory block in reply' }) })
  state.runs = [...state.runs, run.id].slice(-MAX_RUNS)
  // Mark before saving, so a crash cannot leave a queued operation unlisted.
  if (state.outbox.length) {
    ensureDir(pendingDir())
    fs.writeFileSync(path.join(pendingDir(), sourceId), '')
  }
  writeJson(stateFile(sourceId), state)
  log(sourceId, entries)
}

const request = async (method, url, body) => {
  const response = await fetch(`${config.memoryUrl}/api/memory${url}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(Math.min(config.memoryTimeoutMs, REQUEST_TIMEOUT)),
  })
  const reply = await response.json().catch(() => null)
  if (response.ok) return reply
  const detail = typeof reply?.error === 'string' ? `: ${reply.error}` : ''
  throw Object.assign(new Error(`Memory ${method} failed (${response.status})${detail}`), { status: response.status })
}

// Every operation is safe to repeat: create uses a fixed id, an existing id
// becomes a full replace, and deleting an absent memory is already done.
const apply = async (sourceId, op) => {
  if (op.op === 'delete') {
    try {
      await request('DELETE', `/memories/${op.id}`)
      return 'deleted'
    } catch (err) {
      if (err.status !== 404) throw err
      return 'absent'
    }
  }
  const fields = { title: op.title, content: op.content, evidence: op.evidence }
  try {
    const created = await request('POST', '/memories',
      { id: op.id, ...fields, sourceSessionId: sourceId, memorySessionId: op.memorySessionId })
    if (created?.id !== op.id) {
      // A memory service without fixed-id support would add a copy per update.
      if (typeof created?.id === 'string') await request('DELETE', `/memories/${created.id}`).catch(() => null)
      throw new Error('Memory service ignored the requested id. Restart services/memory on the current code.')
    }
    return 'created'
  } catch (err) {
    if (err.status !== 409) throw err
  }
  await request('PATCH', `/memories/${op.id}`, fields)
  return 'updated'
}

// Deliver queued operations in order. A transient failure keeps the operation
// at the head of its queue and pauses all delivery, so order is preserved.
const drain = async (schedule = () => {}) => {
  if (!enabled()) return
  if (Date.now() < retryAt) return schedule(retryAt)
  let names
  try { names = fs.readdirSync(pendingDir()) } catch (err) {
    if (err.code === 'ENOENT') return
    throw err
  }
  let budget = DRAIN_LIMIT
  for (const sourceId of names) {
    if (sourceId.startsWith('.')) continue
    const state = load(sourceId)
    while (state.outbox.length && budget > 0) {
      const op = state.outbox[0]
      budget -= 1
      let outcome = null
      let failure = null
      try { outcome = await apply(sourceId, op) } catch (err) { failure = err }
      const base = { ts: Date.now(), runId: op.runId, batchId: op.batchId, op: op.op, key: op.key, id: op.id }
      if (failure && !PERMANENT.includes(failure.status)) {
        op.attempts += 1
        state.lastError = failure.message || String(failure)
        writeJson(stateFile(sourceId), state)
        if (op.attempts === 1) log(sourceId, [{ ...base, event: 'retrying', detail: state.lastError }])
        retryAt = Date.now() + RETRY_DELAY
        return schedule(retryAt)
      }
      state.outbox.shift()
      const entry = state.keys[op.key]
      // A later queued operation for the same key decides its final state.
      if (entry && !state.outbox.some(next => next.key === op.key)) {
        if (failure) entry.status = 'failed'
        else entry.appliedAt = base.ts
      }
      state.lastError = failure ? failure.message || String(failure) : null
      writeJson(stateFile(sourceId), state)
      log(sourceId, [failure ? { ...base, event: 'failed', detail: state.lastError } : { ...base, event: 'applied', outcome }])
    }
    if (!state.outbox.length) fs.rmSync(path.join(pendingDir(), sourceId), { force: true })
    if (budget <= 0) return schedule(Date.now())
  }
}

module.exports = { enabled, instruction, split, record, drain }
