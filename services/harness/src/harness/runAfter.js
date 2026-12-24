const fs = require('fs')
const { randomUUID } = require('crypto')
const { setTimeout: delay } = require('node:timers/promises')
const config = require('../config')
const paths = require('../store/paths')
const { readJson, writeJson } = require('../store/jsonFile')
const sessionStore = require('../store/sessionStore')
const sessionIndex = require('../store/sessionIndex')
const sessionLock = require('../store/sessionLock')
const workspaceStore = require('../store/workspaceStore')
const eventLog = require('../store/eventLog')
const registry = require('../registry')
const { prepareChatName, requestChatName } = require('../categorizer')
const { correctText } = require('../spellcheck')
const automations = require('../store/promptAutomations')
const { userPrompt, supplied } = require('../prompt/provenance')
const { sessionContext } = require('../prompt/context')
const { parseInputCommand } = require('../prompt/triggers')

// A bound run is still in progress while it is running or waiting on the user.
// Failure, stop, pause, and a recovered interruption all end the wait.
const RUN_DONE = new Set(['completed', 'error', 'cancelled', 'interrupted', 'disconnected'])
const SESSION_DONE = new Set(['paused', 'stopped', 'error', 'disconnected', 'finished'])

const fail = (message, status) => {
  throw Object.assign(new Error(message), { status })
}

// Ids from the UI may be qualified as `<id>@<machine>`. This process only has local sessions.
const localId = (value) => {
  const trimmed = String(value).trim()
  const at = trimmed.lastIndexOf('@')
  return at < 0 ? trimmed : trimmed.slice(0, at)
}

const workspaceIdOf = (session) => session.workspaceId
  || workspaceStore.findWorkspaceByCwd(session.cwd, config.writeDir)?.id
  || null

// Child-result delivery continues the bound turn, so a later delivery run inherits the wait.
const followDelivery = (depSession, run) => {
  if (!depSession || !run?.endedAt) return run
  const latest = sessionStore.listRuns(depSession.id, config.writeDir).at(-1)
  return latest && latest.id !== run.id && latest.delegationDelivery ? latest : run
}

const boundEnded = (depSession, boundRun) => {
  if (!boundRun) return true
  if (depSession?.status === 'subagent') return false
  const run = followDelivery(depSession, boundRun)
  if (run.endedAt) return true
  if (RUN_DONE.has(run.status)) return true
  if (depSession?.status === 'awaiting_input' || depSession?.status === 'running') {
    const owner = readJson(paths.daemonPid(depSession.id, config.writeDir), null)
    return Boolean(owner?.runId === run.id && owner.pid && !sessionLock.ownerAlive(owner))
  }
  if (depSession && SESSION_DONE.has(depSession.status)) return true
  return false
}

const assertAcyclic = (sessionId, dependency) => {
  const seen = new Set([sessionId])
  let current = dependency
  while (current?.status === 'queued' && current.runAfter?.sessionId) {
    seen.add(current.id)
    const nextId = current.runAfter.sessionId
    if (seen.has(nextId)) fail('run after would create a circular dependency', 400)
    if (current.runAfter.runId) break
    current = sessionStore.loadSession(nextId, config.writeDir)
  }
}

const dependencyEnded = (session) => {
  const { runAfter } = session
  const dep = sessionStore.loadSession(runAfter.sessionId, config.writeDir)
  if (runAfter.runId) {
    return boundEnded(dep, sessionStore.loadRun(runAfter.sessionId, runAfter.runId, config.writeDir))
  }

  // Only first prompts can be queued. Launch copies createdAt to userSentAt,
  // so a cancelled prompt cannot attach its waiters to a later submission.
  if (dep?.status === 'queued') return Boolean(dep.runAfter && dep.runAfter.createdAt !== runAfter.queuedAt)
  const bound = sessionStore.listRuns(runAfter.sessionId, config.writeDir)
    .find(run => run.userSentAt === runAfter.queuedAt)
  if (boundEnded(dep, bound)) return true
  sessionStore.updateSession(session.id, {
    runAfter: { ...runAfter, runId: bound.id },
  }, config.writeDir)
  return false
}

const replyEntry = (session, mode) => {
  const workspace = registry.sessionWorkspace(session)
  const harness = workspace ? registry.makeHarnessApi(workspace, session) : undefined
  const entry = registry.requireMode(workspace, mode, { harness, provider: session.provider })
  if (entry.kind !== 'turn') fail(`run after does not support mode ${mode}`, 400)
  return entry
}

const claimFile = (sessionId) => paths.runAfterDispatchFile(sessionId, config.writeDir)
const cancelFile = (sessionId) => paths.runAfterCancelFile(sessionId, config.writeDir)

const readClaim = (sessionId) => readJson(claimFile(sessionId), null)

const clearFile = (file) => {
  try { fs.rmSync(file, { force: true }) } catch { /* already gone */ }
}

const clearClaim = (sessionId) => clearFile(claimFile(sessionId))
const clearCancel = (sessionId) => clearFile(cancelFile(sessionId))

const cancelled = (sessionId) => {
  try { return fs.existsSync(cancelFile(sessionId)) } catch { return false }
}

const requestCancel = (sessionId) => {
  writeJson(cancelFile(sessionId), { at: Date.now() })
}

const daemonAlive = (sessionId) => {
  const owner = readJson(paths.daemonPid(sessionId, config.writeDir), null)
  return sessionLock.ownerAlive(owner)
}

const retirePrompt = (sessionId, document) => {
  try {
    automations.retireUnbound(document?.promptAutomationId, sessionId, config.writeDir)
  } catch (error) {
    console.error('Could not retire queued prompt automation', error.message)
  }
}

const clearGeneratedName = session => session.autoNameKey
  ? { name: null, autoNameKey: null, autoNamePending: null }
  : {}

const cancelQueued = (session) => {
  clearClaim(session.id)
  clearCancel(session.id)
  clearFile(paths.controlFile(session.id, config.writeDir))
  for (const run of sessionStore.listRuns(session.id, config.writeDir)) {
    if (!run.endedAt) {
      sessionStore.updateRun(session.id, run.id, { status: 'cancelled', endedAt: Date.now() }, config.writeDir)
    }
  }
  const updated = sessionStore.updateSession(session.id, {
    status: 'stopped', runAfter: null, ...clearGeneratedName(session),
  }, config.writeDir)
  retirePrompt(session.id, session.runAfter?.promptProvenance)
  eventLog.append(session.id, { type: 'status', status: 'stopped' }, config.writeDir)
  return updated
}

const failLaunch = (session, message) => {
  const current = sessionStore.loadSession(session.id, config.writeDir) || session
  if (current.status === 'stopped') return current
  clearClaim(session.id)
  clearCancel(session.id)
  const run = sessionStore.listRuns(session.id, config.writeDir).at(-1)
  const runId = run?.id || null
  eventLog.append(session.id, { type: 'error', message, ...(runId ? { runId } : {}) }, config.writeDir)
  if (run && !run.endedAt) {
    sessionStore.updateRun(session.id, run.id, {
      status: 'error', error: message, endedAt: Date.now(),
    }, config.writeDir)
  }
  return sessionStore.updateSession(session.id, {
    status: 'error',
    runAfter: null,
    lastError: { message, runId, at: Date.now() },
  }, config.writeDir)
}

// Caller holds the session lock. File reads only; do not wait on the dependency.
const launchLocked = (session) => {
  const { prompt, mode, promptProvenance, images } = session.runAfter
  let entry
  try {
    entry = replyEntry(session, mode)
  } catch (err) {
    failLaunch(session, err.message || String(err))
    return null
  }
  if (cancelled(session.id)) {
    cancelQueued(session)
    return null
  }
  writeJson(claimFile(session.id), {
    pid: process.pid,
    identity: sessionLock.identity(),
    at: Date.now(),
  })
  try {
    return require('./Harness').spawnRun(session.id, entry.id === 'plan' ? 'plan' : 'run', {
      mode,
      prompt,
      promptProvenance,
      images,
      rewriteInput: session.runAfter.rewriteInput,
      allowQueued: true,
      userSentAt: session.runAfter.createdAt ?? null,
    })
  } catch (err) {
    const current = sessionStore.loadSession(session.id, config.writeDir) || session
    if (err.code === 'stopped' || cancelled(session.id)) {
      cancelQueued(current)
      return null
    }
    failLaunch(current, err.message || String(err))
    return null
  } finally {
    clearClaim(session.id)
  }
}

const dispatchOne = (sessionId, retryAt = () => {}) => {
  let lock
  try {
    lock = sessionLock.acquire(sessionId, config.writeDir)
  } catch (err) {
    if (err.status === 409) {
      if (!daemonAlive(sessionId)) retryAt(Date.now() + 250)
      return null
    }
    throw err
  }
  try {
    const session = sessionStore.loadSession(sessionId, config.writeDir)
    if (!session || session.status !== 'queued') return null
    if (cancelled(sessionId)) {
      cancelQueued(session)
      return null
    }
    const { runAfter } = session
    if (!runAfter?.sessionId || (!runAfter.runId && !Number.isFinite(runAfter.queuedAt)) || runAfter.prompt == null || !runAfter.mode) {
      failLaunch(session, 'Queued run is missing its prompt')
      return null
    }
    if (daemonAlive(sessionId)) return null
    const claim = readClaim(sessionId)
    if (claim && sessionLock.ownerAlive(claim)) return null
    if (claim) {
      failLaunch(session, 'Queued run failed to start')
      return null
    }
    // Resume interrupted preparation and upgrade entries queued before revisions.
    if (runAfter.preparing || !runAfter.revision) {
      if (!sessionLock.ownerAlive(runAfter.preparing)) {
        try {
          beginPreparation(session, runAfter, runAfter.preparing?.spellcheck)
        } catch (error) {
          failLaunch(session, error.message)
          return null
        }
      }
      retryAt(Date.now() + 5000)
      return null
    }
    if (!dependencyEnded(session)) return null
    return launchLocked(session)
  } finally {
    lock.release()
  }
}

// Never hold the dispatch lease across a spellcheck, plugin or speech request.
// Only the revision that is still queued can publish its result.
const finishPreparation = async (sessionId, revision, result) => {
  let lock
  while (!lock) {
    const current = sessionStore.loadSession(sessionId, config.writeDir)
    if (current?.runAfter?.revision !== revision || !current.runAfter.preparing) return
    try {
      lock = sessionLock.acquire(sessionId, config.writeDir, { exclusive: true })
    } catch (err) {
      if (err.status !== 409) throw err
      await delay(50)
    }
  }
  try {
    const current = sessionStore.loadSession(sessionId, config.writeDir)
    if (current?.status !== 'queued' || current.runAfter?.revision !== revision || !current.runAfter.preparing) return
    if (cancelled(sessionId)) return cancelQueued(current)
    const { preparing, ...runAfter } = current.runAfter
    sessionStore.updateSession(sessionId, { runAfter: { ...runAfter, ...result } }, config.writeDir)
  } finally {
    lock.release()
  }
  require('./agentEvents').notifyWork('run-after', config.writeDir)
  dispatchOne(sessionId)
}

const prepareQueuedPrompt = async (session, entry, naming) => {
  const { prompt, promptProvenance, preparing, revision, mode } = session.runAfter
  let source = supplied(prompt, promptProvenance)
  let result = {}
  try {
    if (preparing.spellcheck) {
      const text = await correctText(prompt)
      source = { ...source, ...userPrompt(text, prompt) }
    }
    const current = sessionStore.loadSession(session.id, config.writeDir)
    if (current?.runAfter?.revision !== revision) return
    if (cancelled(session.id)) return finishPreparation(session.id, revision, {})
    if (naming && current.autoNamePending && current.autoNameKey === revision) {
      const corrected = preparing.spellcheck ? prepareChatName(source.text) : naming
      if (corrected) requestChatName(session.id, corrected.input, revision)
    }
    result = { prompt: source.text, promptProvenance: source }
    const prepared = await require('../prompt/rewrite').rewritePromptWithProvenance(source, {
      ...sessionContext(session, mode),
      provider: session.provider,
      baseMode: entry.base || mode,
      first: !session.fork && !session.providerAgentId,
      terse: Boolean(entry.terse),
      rewriteSpeech: true,
      skipMcp: true,
    }, { prepareOnly: true })
    result = {
      prompt: prepared.text,
      promptProvenance: {
        ...prepared,
        triggerText: source.triggerText,
        promptAutomationId: source.promptAutomationId,
        promptAutomationsParsed: true,
      },
      rewriteInput: source.text,
    }
  } catch (err) {
    // Keep the corrected input and let normal turn assembly retry the rewrite.
    console.error(`Queued prompt preparation for ${session.id} failed: ${err.message}`)
  }
  await finishPreparation(session.id, revision, result)
}

const beginPreparation = (session, input, spellcheck = false, entry = replyEntry(session, input.mode)) => {
  const revision = input.revision ?? randomUUID()
  const runAfter = {
    ...input,
    revision,
    rawPrompt: input.rawPrompt ?? input.promptProvenance?.triggerText ?? input.promptProvenance?.originalText ?? input.prompt,
    preparing: { pid: process.pid, identity: sessionLock.identity(), spellcheck },
  }
  const naming = entry.autoName && (session.autoNameKey || (session.name == null && session.autoNamePending !== false))
    && prepareChatName(input.prompt)
  const updated = sessionStore.updateSession(session.id, {
    status: 'queued',
    runAfter,
    ...(!session.mode ? { mode: input.mode } : {}),
    ...(naming ? { name: naming.name, autoNamePending: true, autoNameKey: revision } : clearGeneratedName(session)),
  }, config.writeDir)
  setImmediate(() => {
    if (spellcheck) require('./agentEvents').notifyWork('run-after', config.writeDir)
    prepareQueuedPrompt(updated, entry, naming).catch(err => {
      console.error(`Could not save queued prompt for ${session.id}: ${err.message}`)
      const current = sessionStore.loadSession(session.id, config.writeDir)
      if (current?.runAfter?.revision === revision && current.runAfter.preparing) {
        failLaunch(current, err.message)
      }
    })
  })
  return updated
}

const edit = (sessionId, { prompt, revision }) => {
  if (typeof prompt !== 'string') fail('prompt must be a string', 400)
  if (!sessionStore.loadSession(sessionId, config.writeDir)) fail('session not found', 404)
  const lock = sessionLock.acquire(sessionId, config.writeDir, { exclusive: true })
  try {
    const session = sessionStore.loadSession(sessionId, config.writeDir)
    const previous = session?.runAfter
    if (!previous || session.status !== 'queued' || cancelled(sessionId) || readClaim(sessionId) || daemonAlive(sessionId)) {
      fail('This session is no longer waiting for a prompt edit.', 409)
    }
    if ((previous.revision ?? null) !== revision) fail('The queued prompt has changed. Review the latest version.', 409)
    const document = automations.prepare(sessionId, userPrompt(prompt), config.writeDir).prompt
    try {
      if (!document.text.trim() && !previous.images?.length) fail('A queued prompt needs text or an image.', 400)
      if (parseInputCommand(document.text)) fail('Local commands cannot replace a queued prompt.', 400)
      const updated = beginPreparation(session, {
        ...previous,
        rawPrompt: prompt,
        revision: randomUUID(),
        prompt: document.text,
        promptProvenance: { ...document, speechToText: previous.promptProvenance?.speechToText === true },
        rewriteInput: undefined,
      }, true)
      retirePrompt(sessionId, previous.promptProvenance)
      return updated
    } catch (err) {
      retirePrompt(sessionId, document)
      throw err
    }
  } finally {
    lock.release()
  }
}

// Null means the dependency already ended and the caller should start the run now.
const enqueue = (session, { prompt, mode, runAfterSessionId, promptProvenance, images }) => {
  if (typeof runAfterSessionId !== 'string') fail('runAfterSessionId must be a string', 400)
  const depId = localId(runAfterSessionId)
  if (!depId) fail('runAfterSessionId must be a session id', 400)
  if (sessionStore.listRuns(session.id, config.writeDir).length) {
    fail('runAfterSessionId is only allowed on the first prompt', 400)
  }
  if (session.status === 'queued') fail('session is queued', 409)
  if (['running', 'awaiting_input'].includes(session.status)) {
    fail(`Session ${session.id} already has an active run`, 409)
  }
  if (depId === session.id) fail('runAfterSessionId must be a different session', 400)
  const dep = sessionStore.loadSession(depId, config.writeDir)
  if (!dep) fail(`session not found: ${depId}`, 404)
  const workspaceId = workspaceIdOf(session)
  const depWorkspaceId = workspaceIdOf(dep)
  if (!workspaceId || workspaceId !== depWorkspaceId) {
    fail('runAfterSessionId must be a session in the same workspace', 400)
  }
  const entry = replyEntry(session, mode)
  let target
  if (dep.status === 'queued') {
    if (!Number.isFinite(dep.runAfter?.createdAt)) fail('queued session has no pending prompt', 409)
    assertAcyclic(session.id, dep)
    target = { runId: null, queuedAt: dep.runAfter.createdAt }
  } else {
    const bound = sessionStore.listRuns(dep.id, config.writeDir).at(-1)
    if (!bound) fail('run after session has no run', 400)
    if (boundEnded(dep, bound)) return null
    target = { runId: bound.id }
  }
  clearClaim(session.id)
  clearCancel(session.id)
  const runAfter = {
    createdAt: Date.now(),
    sessionId: dep.id,
    ...target,
    prompt: prompt == null ? '' : String(prompt),
    ...(images?.length ? { images } : {}),
    ...(promptProvenance ? { promptProvenance } : {}),
    mode,
  }
  const updated = beginPreparation(session, runAfter, false, entry)
  const chatInteractionStore = require('../store/chatInteractionStore')
  if (chatInteractionStore.isUserMessage({ prompt, promptProvenance, images })) chatInteractionStore.recordUser(session.id, runAfter.createdAt, config.writeDir)
  eventLog.append(session.id, {
    type: 'status',
    status: 'queued',
    runAfterSessionId: dep.id,
    runAfterRunId: runAfter.runId,
  }, config.writeDir)
  return { queued: true, session: updated }
}

let pumping = false

const pump = async (retryAt = () => {}) => {
  if (pumping) return
  pumping = true
  try {
    for (const session of sessionIndex.query({ statuses: ['queued'], includeArchived: true })) {
      try { dispatchOne(session.id, retryAt) }
      catch (err) {
        process.stderr.write(`run after ${session.id}: ${err && err.message ? err.message : err}\n`)
      }
      await new Promise(resolve => setImmediate(resolve))
    }
  } finally {
    pumping = false
  }
}

module.exports = {
  enqueue,
  edit,
  dispatchOne,
  pump,
  cancelled,
  requestCancel,
  cancelQueued,
}
