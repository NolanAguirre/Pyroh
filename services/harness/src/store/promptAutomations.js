const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')
const config = require('../config')
const paths = require('./paths')
const { readJson, writeJson, ensureDir } = require('./jsonFile')
const fileLock = require('./fileLock')
const { loadSession } = require('./sessionRecord')
const { ownerAlive, identity } = require('./sessionLock')
const { killTree } = require('../harness/processTree')

const ENV = process.env
const directory = writeDir => path.join(writeDir, 'prompt-automation-jobs')
const stateFile = writeDir => path.join(directory(writeDir), 'state.json')
const change = (writeDir, action) => {
  ensureDir(directory(writeDir))
  const lease = fileLock.acquire(path.join(directory(writeDir), 'state.lock'))
  try {
    const state = readJson(stateFile(writeDir), { submissions: [], executions: [] })
    const result = action(state)
    const terminal = state.executions.filter(item => !['queued', 'running'].includes(item.status))
      .sort((a, b) => b.createdAt - a.createdAt).slice(0, 500)
    state.executions = [...state.executions.filter(item => ['queued', 'running'].includes(item.status)), ...terminal]
    state.submissions = [...state.submissions.filter(item => !item.retired),
      ...state.submissions.filter(item => item.retired).sort((a, b) => b.createdAt - a.createdAt).slice(0, 1000)]
    writeJson(stateFile(writeDir), state)
    return result
  } finally { lease.release() }
}
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')
const validToken = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value)

// Only this opaque receipt travels with provenance. Captures and executable
// details live here, outside prompt documents and provider request metadata.
const prepare = (sessionId, document, writeDir = config.writeDir) => {
  if (['kanban-assistant', 'speech-rewrite', 'ai-archive'].includes(loadSession(sessionId, writeDir)?.internalRole)) {
    return { prompt: { ...document, promptAutomationId: undefined, promptAutomationsParsed: true }, matches: [], stripped: false }
  }
  if (document.promptAutomationsParsed) return { prompt: document, matches: [], stripped: false }
  return require('../prompt/automations').withRulesLock(writeDir, () => {
    const parsed = require('../prompt/automations').stripPrompt(document, { messageType: document.messageType, writeDir })
    if (document.messageType === 'user') parsed.prompt = { ...parsed.prompt, promptAutomationsParsed: true }
    if (!parsed.matches.length) return { ...parsed, stripped: parsed.prompt.text !== document.text }
    const session = loadSession(sessionId, writeDir)
    if (!session) throw Object.assign(new Error('session not found'), { status: 404 })
    const id = crypto.randomUUID()
    change(writeDir, state => {
      if (state.submissions.filter(item => !item.retired).length >= 10000) throw new Error('Too many pending prompt automations')
      state.submissions.push({ id, originSessionId: sessionId, workspaceId: session.workspaceId,
        sessionId: null, runId: null, createdAt: Date.now(), seen: [],
        matches: parsed.matches.filter(match => match.rule.enabled).map(match => ({
          rule: match.rule, arguments: match.arguments, fingerprint: hash(match.rule),
        })) })
    })
    return { ...parsed, stripped: true, prompt: { ...parsed.prompt, promptAutomationId: id } }
  })
}

const retireUnbound = (token, sessionId, writeDir = config.writeDir) => {
  if (!validToken(token)) return
  change(writeDir, state => {
    const item = state.submissions.find(item => item.id === token && item.originSessionId === sessionId)
    if (item && !item.runId) item.retired = true
  })
}

const bind = (token, sessionId, runId, writeDir = config.writeDir) => {
  if (!validToken(token)) return
  change(writeDir, state => {
    const item = state.submissions.find(item => item.id === token)
    if (!item || item.retired || item.runId) return
    const session = loadSession(sessionId, writeDir)
    // A user-selected new-chat mode can transfer the receipt within its workspace.
    if (!session || (item.originSessionId !== sessionId && item.workspaceId !== session.workspaceId)) return
    item.sessionId = sessionId
    item.runId = runId
    item.boundAt = Date.now()
    item.cwd = require('./workspaceStore').resolveSessionCwd(session, writeDir)
  })
}

const cancelRule = (ruleId, writeDir = config.writeDir) => change(writeDir, state => {
  for (const item of state.submissions) {
    for (const [index, match] of item.matches.entries()) {
      if (match.rule.id !== ruleId || state.executions.some(execution => execution.submissionId === item.id && execution.ruleId === ruleId)) continue
      state.executions.push({ id: hash([item.id, index, 'cancelled']), submissionId: item.id, ruleId, ruleName: match.rule.name,
        sessionId: item.sessionId || item.originSessionId, runId: item.runId, event: match.rule.event, status: 'skipped',
        createdAt: item.createdAt, endedAt: Date.now(), error: 'Rule changed, disabled, or deleted' })
    }
    item.matches = item.matches.filter(match => match.rule.id !== ruleId)
    if (!item.matches.length) item.retired = true
  }
  for (const item of state.executions) if (item.ruleId === ruleId && item.status === 'queued') {
    item.status = 'skipped'
    item.error = 'Rule changed, disabled, or deleted'
    item.endedAt = Date.now()
  }
})

const receive = (event, kind = 'run', writeDir = config.writeDir) => {
  if (!event.eventId || (kind === 'run' && event.scope === 'step')) return
  change(writeDir, state => {
    for (const item of state.submissions) {
      if (!item.runId || item.retired) continue
      const own = event.sessionId === item.sessionId && event.runId === item.runId
      const directChild = kind === 'run' && event.parentSessionId === item.sessionId && event.parentRunId === item.runId
      if (!own && !directChild) continue
      if (event.at < item.createdAt && !(own && event.type === 'started')) continue
      if (own && kind === 'run' && event.type !== 'started') item.endedAt = event.at
      if (item.seen.includes(event.eventId)) continue
      item.seen.push(event.eventId)
      const selected = `${own ? kind : 'child'}.${event.type}`
      for (const [index, match] of item.matches.entries()) {
        if (match.rule.event !== selected) continue
        const id = hash([item.id, index, event.eventId])
        if (state.executions.some(execution => execution.id === id)) continue
        state.executions.push({ id, submissionId: item.id, ruleId: match.rule.id, ruleName: match.rule.name,
          sessionId: item.sessionId, runId: item.runId, event: selected, eventId: event.eventId,
          eventSessionId: event.sessionId, eventRunId: event.runId, questionId: event.questionId || null,
          status: 'queued', createdAt: Date.now(), cwd: item.cwd, rule: match.rule,
          arguments: match.arguments, fingerprint: match.fingerprint })
      }
    }
  })
}

// The local event inbox survives daemon exit and works without NATS. Lifecycle
// outbox replay and subscribers may redeliver safely using the same event ID.
const enqueueEvent = (event, kind, writeDir = config.writeDir) => {
  if (!event.eventId || !/^[a-zA-Z0-9_-]+$/.test(event.eventId)) return
  writeJson(path.join(directory(writeDir), 'events', `${kind}-${event.eventId}.json`), { event, kind })
  require('../harness/agentEvents').notifyWork('automations', writeDir)
}
const eventFiles = writeDir => {
  try { return fs.readdirSync(path.join(directory(writeDir), 'events')).filter(name => name.endsWith('.json') && !name.startsWith('.')) }
  catch (error) { if (error.code === 'ENOENT') return []; throw error }
}
const replayStart = (token, sessionId, runId, writeDir = config.writeDir) => {
  bind(token, sessionId, runId, writeDir)
  const run = readJson(paths.runFile(sessionId, runId, writeDir))
  const started = run?.lifecycleEvents?.find(item => item.type === 'started')
  if (started) enqueueEvent({ ...started, sessionId, runId, scope: 'run' }, 'run', writeDir)
}

const execute = async (job, writeDir) => {
  let outputBytes = 0
  let stdout = ''
  let stderr = ''
  let truncated = false
  let timedOut = false
  let child
  let timer
  const collect = (chunk, target) => {
    const available = Math.max(0, 32768 - outputBytes)
    const part = chunk.subarray(0, available)
    outputBytes += part.length
    if (chunk.length > available) truncated = true
    if (target === 'stdout') stdout += part.toString('utf8')
    else stderr += part.toString('utf8')
  }
  const terminate = () => {
    if (!child?.pid) return
    if (process.platform === 'win32' && (child.exitCode !== null || child.signalCode !== null)) return
    try { killTree(child.pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch {} }
  }
  let result
  try {
    const argv = job.rule.programArgs.map(value => value.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g,
      (_, name) => String(job.arguments[name])))
    if (argv.some(value => value.includes('\0') || Buffer.byteLength(value) > 32768)
      || argv.reduce((size, value) => size + Buffer.byteLength(value), 0) > 131072) throw new Error('Expanded arguments exceed limits')
    result = await new Promise(resolve => {
      const rulesStore = require('../prompt/automations')
      child = rulesStore.withRulesLock(writeDir, () => {
        const current = rulesStore.listRules(writeDir).find(rule => rule.id === job.ruleId)
        if (!current?.enabled || hash(current) !== job.fingerprint) return null
        return spawn(job.rule.program, argv, { cwd: job.cwd, shell: false, detached: process.platform !== 'win32',
          windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...ENV, PWD: job.cwd } })
      })
      if (!child) {
        resolve({ status: 'skipped', error: 'Rule changed, disabled, or deleted' })
        return
      }
      child.stdout.on('data', chunk => collect(chunk, 'stdout'))
      child.stderr.on('data', chunk => collect(chunk, 'stderr'))
      child.once('error', error => resolve({ status: 'failed', error: error.message }))
      child.once('close', (exitCode, signal) => resolve({
        status: timedOut ? 'timed_out' : exitCode === 0 ? 'completed' : 'failed', exitCode, signal,
      }))
      if (child.pid) change(writeDir, state => {
        const item = state.executions.find(item => item.id === job.id)
        if (item) item.process = { pid: child.pid, identity: identity(child.pid) }
      })
      timer = setTimeout(() => {
        timedOut = true
        terminate()
        // A descendant may retain pipe descriptors after its process group exits.
        child.stdout.destroy()
        child.stderr.destroy()
        resolve({ status: 'timed_out', error: 'Execution timeout exceeded' })
      }, job.rule.timeoutMs)
    })
  } catch (error) {
    terminate()
    result = { status: 'failed', error: error.message }
  }
  finally { clearTimeout(timer) }
  change(writeDir, state => {
    const item = state.executions.find(item => item.id === job.id)
    if (item?.status === 'running') Object.assign(item, result, { stdout, stderr, truncated, endedAt: Date.now() })
  })
}

const pumps = new Map()
const pump = (writeDir = config.writeDir) => {
  if (pumps.has(writeDir)) return pumps.get(writeDir)
  const pending = (async () => {
    const events = eventFiles(writeDir).map(name => ({ name, ...readJson(path.join(directory(writeDir), 'events', name)) }))
      .filter(item => item.event).sort((a, b) => a.event.at - b.event.at || a.event.sequence - b.event.sequence)
    for (const item of events) {
      receive(item.event, item.kind, writeDir)
      fs.rmSync(path.join(directory(writeDir), 'events', item.name), { force: true })
    }
    const jobs = change(writeDir, state => {
      for (const submission of state.submissions) {
        if (submission.retired || !submission.endedAt || !submission.matches.every(match => match.rule.event.startsWith('run.'))) continue
        for (const [index, match] of submission.matches.entries()) {
          if (state.executions.some(item => item.submissionId === submission.id && item.ruleId === match.rule.id)) continue
          state.executions.push({ id: hash([submission.id, index, 'unmatched']), submissionId: submission.id,
            ruleId: match.rule.id, ruleName: match.rule.name, sessionId: submission.sessionId, runId: submission.runId,
            event: match.rule.event, status: 'skipped', createdAt: submission.createdAt, endedAt: submission.endedAt,
            error: 'Run turn ended without this event' })
        }
        submission.retired = true
      }
      const rules = require('../prompt/automations').listRules(writeDir)
      for (const item of state.executions) {
        if (item.status === 'running' && !ownerAlive(item.owner)) {
          if (ownerAlive(item.process)) {
            try { killTree(item.process.pid, 'SIGKILL') } catch {}
          }
          Object.assign(item, { status: 'interrupted', endedAt: Date.now(),
            error: 'Executor stopped. Not retried because program side effects are uncertain.' })
        }
        if (item.status !== 'queued') continue
        const current = rules.find(rule => rule.id === item.ruleId)
        if (!current?.enabled || hash(current) !== item.fingerprint) Object.assign(item, {
          status: 'skipped', endedAt: Date.now(), error: 'Rule changed, disabled, or deleted',
        })
      }
      const capacity = Math.max(0, 4 - state.executions.filter(item => item.status === 'running').length)
      const selected = state.executions.filter(item => item.status === 'queued').slice(0, capacity)
      for (const item of selected) Object.assign(item, { status: 'running', startedAt: Date.now(),
        owner: { pid: process.pid, identity: identity() } })
      return selected
    })
    await Promise.all(jobs.map(job => execute(job, writeDir)))
    if (jobs.length) require('../harness/agentEvents').notifyWork('automations', writeDir)
  })().finally(() => pumps.delete(writeDir))
  pumps.set(writeDir, pending)
  return pending
}

const listExecutions = ({ sessionId, limit = 100 } = {}, writeDir = config.writeDir) => {
  if (sessionId !== undefined && (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(sessionId))) throw new Error('Invalid sessionId')
  const count = Number(limit)
  if (!Number.isSafeInteger(count) || count < 1 || count > 500) throw new Error('limit must be an integer from 1 to 500')
  const state = readJson(stateFile(writeDir), { submissions: [], executions: [] })
  const waiting = state.submissions.filter(item => !item.retired).flatMap(item => item.matches.flatMap((match, index) => {
    if (state.executions.some(execution => execution.submissionId === item.id && execution.ruleId === match.rule.id)) return []
    return [{ id: `${item.id}:${index}`, submissionId: item.id, ruleId: match.rule.id, ruleName: match.rule.name,
      sessionId: item.sessionId || item.originSessionId, runId: item.runId, event: match.rule.event,
      status: item.endedAt && match.rule.event.startsWith('run.') ? 'skipped' : 'waiting', createdAt: item.createdAt,
      ...(item.endedAt && match.rule.event.startsWith('run.') ? { error: 'Run turn ended without this event', endedAt: item.endedAt } : {}) }]
  }))
  return [...state.executions, ...waiting]
    .filter(item => !sessionId || item.sessionId === sessionId)
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, count)
    .map(({ rule, arguments: captures, fingerprint, owner, process: processOwner, ...item }) => item)
}

module.exports = { prepare, retireUnbound, bind, replayStart, cancelRule, receive, enqueueEvent, pump, listExecutions }
