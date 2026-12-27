const config = require('../config')
const paths = require('../store/paths')
const { readJson, readJsonAsync, writeJson } = require('../store/jsonFile')
const sessionStore = require('../store/sessionStore')
const sessionIndex = require('../store/sessionIndex')
const kanbanCardIds = require('../store/kanbanCardIds')
const chatInteractionStore = require('../store/chatInteractionStore')
const workspaceStore = require('../store/workspaceStore')
const questionStore = require('../store/questionStore')
const steerStore = require('../store/steerStore')
const imageStore = require('../store/imageStore')
const proc = require('./process')
const { requestSpawn } = require('./spawnRequest')
const { listProviders } = require('../agents/driver')
const sessionLock = require('../store/sessionLock')
const { normalizeRunOptions, validatePromptDocument, validateSavedDescriptor } = require('../sdk')
const registry = require('../registry')
const { prepareChatName, requestChatName } = require('../categorizer')
const prompts = require('../prompts')
const { sessionModel, sessionContext } = require('../prompt/context')
const { isDelegatedChild, detachDelegation } = require('../store/delegationBoundary')
const { resolveModelSetting, targetOptions } = require('../store/modelSettings')

const workflowMode = (session) => {
  if (!session?.mode) return null
  if (['agent', 'ask', 'plan'].includes(session.mode)) return null
  const entry = registry.findMode(registry.sessionWorkspace(session), session.mode)
  return entry?.pipeline || entry?.workflow ? entry : null
}

const isWorkflowResume = (session) => {
  if (!session) return false
  if (typeof session.workflowPending === 'boolean') return session.workflowPending
  return session.currentStep !== 'done' && Boolean(session.workflowPlugin || workflowMode(session))
    && (Boolean(session.currentStep) || ['running', 'awaiting_input', 'paused', 'stopped', 'error', 'disconnected'].includes(session.status))
}

const replyMode = (session) => session?.mode && !session.workflowPlugin && !workflowMode(session)
  ? session.mode : 'agent'

// A mode that spawns a sibling session (memories, token waste, newSession
// plugins) runs as a plain turn when sent to a session already in that mode.
const repliesInPlace = (session, entry) =>
  Boolean(entry?.newSession) && !entry.pipeline && !entry.workflow && !entry.createRuntime
    && session?.mode === entry.id

const lastPluginRun = (sessionId, mode) =>
  sessionStore.listRuns(sessionId, config.writeDir).findLast((item) => item.mode === mode && item.plugin)?.plugin

// Launch a detached daemon for a freshly created run. Returns the run record.
// autoName marks prompts typed by the user, in modes that may name an unnamed session.
// A session spawned from the source runs on the picked provider and model,
// falling back to the source's.
const resolveSpawnTarget = (source, target = {}) => {
  if (target.model === 'inherit') return resolveModelSetting(null, { parent: source, explicit: { model: 'inherit' } })
  const provider = target.provider || source.provider
  if (!listProviders().includes(provider)) {
    throw Object.assign(new Error(`unknown provider: ${provider}`), { status: 400 })
  }
  const requested = target.model
  const model = requested === undefined || requested === ''
    ? (provider === source.provider ? (sessionModel(source) || null) : null)
    : requested
  return { provider, model }
}

// Provider options such as reasoning effort only carry over to the same provider and model.
const spawnSessionFields = (source, { provider, model, codex, grok, claude }) => {
  const keepOptions = provider === source.provider && (model || null) === (sessionModel(source) || null)
  return {
    provider,
    model,
    ...(keepOptions ? { codex: source.codex, grok: source.grok, claude: source.claude } : {}),
    ...(codex === undefined ? {} : { codex }),
    ...(grok === undefined ? {} : { grok }),
    ...(claude === undefined ? {} : { claude }),
  }
}

// The new chat records the mode picked for it, never new-chat itself. Only
// turn modes fit, since the continuation prompt is an ordinary turn.
const resolveNewChatTarget = (source, target = {}) => {
  const { provider, model } = resolveSpawnTarget(source, target)
  const mode = target.mode || 'agent'
  const entry = registry.requireMode(registry.sessionWorkspace(source), mode, { provider })
  if (entry.kind !== 'turn') {
    throw Object.assign(new Error(`new chat cannot start in ${mode} mode`), { status: 400 })
  }
  return { ...spawnSessionFields(source, { ...target, provider, model }), mode }
}

const assertManualTurn = session => {
  if (require('./delegation').isEpicTicket(session)) {
    throw Object.assign(new Error('Epic ticket sessions are managed by their durable execution'), { status: 409 })
  }
}

const spawnRun = (sessionId, action, { mode, prompt, images, promptProvenance, rewriteInput, autoName = false, handoff, plugin, onPrepared, allowQueued = false, delegationEligible, delegationDelivery, queuedMessage, forkStart = false, userSentAt, epicLaunchToken, kanbanTask }) => {
  const prepared = require('../store/promptAutomations').prepare(sessionId, require('../prompt/provenance').supplied(prompt, promptProvenance), config.writeDir)
  prompt = prepared.prompt.text
  promptProvenance = prepared.prompt
  if (plugin) validateSavedDescriptor(plugin)
  images = imageStore.normalizeImages(sessionId, images, config.writeDir)
  if (images.length && prompt == null) prompt = ''
  const owned = !sessionLock.holds(sessionId, config.writeDir)
  const lock = sessionLock.acquire(sessionId, config.writeDir)
  const stopped = () => Object.assign(new Error('stopped'), { code: 'stopped' })
  try {
    sessionStore.recoverSession(sessionId, config.writeDir)
    const session = sessionStore.loadSession(sessionId, config.writeDir)
    const mcpContinuation = Boolean(queuedMessage?.mcpSourceRunId && queuedMessage.mcpIncludes?.length)
    if (plugin || !registry.RESERVED_MODES.has(mode)) {
      const workspace = registry.sessionWorkspace(session)
      registry.assertBundledPluginEnabled(workspace, mode)
      if (plugin && plugin.id !== mode) registry.assertBundledPluginEnabled(workspace, plugin.id)
    }
    if (require('./delegation').isEpicTicket(session) && (epicLaunchToken !== require('./epicWorker').launchToken ||
        session.stopRequestedAt || session.status === 'stopped' || plugin || (queuedMessage && !mcpContinuation) || handoff ||
        action !== (mode === 'plan' ? 'plan' : 'run'))) {
      throw Object.assign(new Error('Epic ticket sessions can only be launched by their durable execution'), { status: 409 })
    }
    if (session?.fork?.kind === 'native' && (session.fork.state !== 'ready' || !session.providerAgentId)) {
      throw Object.assign(new Error('Native fork creation must finish before starting a turn; retry the original fork request'), { status: 409 })
    }
    if (session?.fork?.initialMessagePending && !forkStart) {
      throw Object.assign(new Error('The initial fork message is still pending; retry the original fork request'), { status: 409 })
    }
    if (session?.status === 'queued' && !allowQueued) {
      throw Object.assign(new Error('session is queued'), { status: 409 })
    }
    const runAfter = require('./runAfter')
    if (allowQueued && runAfter.cancelled(sessionId)) throw stopped()
    require('./delegation').assertChildRun(session, mode, {
      baseMode: plugin?.base, userFollowup: !delegationDelivery && !mcpContinuation,
    })
    const firstUnnamedRun = Boolean(session) && session.name == null &&
      sessionStore.listRuns(sessionId, config.writeDir).length === 0
    require('fs').rmSync(paths.controlFile(sessionId, config.writeDir), { force: true })
    if (allowQueued && runAfter.cancelled(sessionId)) throw stopped()
    const createRun = () => sessionStore.createRun(sessionId, { mode, prompt, images, promptProvenance, rewriteInput, handoff, plugin, delegationEligible, delegationDelivery, queuedMessage, userSentAt }, config.writeDir)
    const epic = mode === 'epic' ? require('./epicExecutionStore') : null
    const preparationPrompt = plugin?.options?.prompt || prompt
    const run = epic ? epic.startPreparation(sessionId, preparationPrompt, createRun) : createRun()
    onPrepared?.(run)
    if (promptProvenance.promptAutomationId && !prompt.trim() && !images.length) {
      const completed = sessionStore.updateRun(sessionId, run.id, { status: 'completed', endedAt: Date.now(), result: '' }, config.writeDir)
      if (allowQueued) sessionStore.updateSession(sessionId, { status: 'idle', runAfter: null }, config.writeDir)
      return completed
    }
    const naming = autoName && firstUnnamedRun && prepareChatName(prompt)
    // Capture older task launches before a follow-up clears their progress state.
    const cardIds = kanbanCardIds(session.kanbanCardIds, session.kanbanTask?.itemId,
      kanbanTask?.itemId, session.epicJob?.ticketId, epic?.preparationEpicId(preparationPrompt))
    sessionStore.updateSession(sessionId, {
      status: 'running',
      ...(allowQueued ? { runAfter: null } : {}),
      ...(naming ? { name: naming.name, autoNamePending: true } : {}),
      ...(cardIds.length ? { kanbanCardIds: cardIds } : {}),
      ...(kanbanTask ? { kanbanTask: { ...kanbanTask, runId: run.id } }
        : session.kanbanTask && !delegationDelivery ? { kanbanTask: null } : {}),
    }, config.writeDir)
    if (allowQueued && runAfter.cancelled(sessionId)) throw stopped()
    const pid = requestSpawn([action, sessionId, '--run-id', run.id], lock)
    if (naming) requestChatName(sessionId, naming.input)
    return { ...run, daemonPid: pid }
  } catch (err) {
    sessionStore.recoverSession(sessionId, config.writeDir)
    throw err
  } finally { if (owned) lock.release() }
}

const spawnWorkflow = (sessionId, { mode, resume = false, prompt, promptProvenance, images, ...target } = {}) => {
  assertManualTurn(sessionStore.loadSession(sessionId, config.writeDir))
  if (images?.length) throw Object.assign(new Error('Image attachments are not supported in workflow mode'), { status: 400 })
  const lock = sessionLock.acquire(sessionId, config.writeDir)
  try {
    sessionStore.recoverSession(sessionId, config.writeDir)
    const session = sessionStore.loadSession(sessionId, config.writeDir)
    if (!session) throw Object.assign(new Error(`session not found: ${sessionId}`), { status: 404 })
    if (session.status === 'queued') throw Object.assign(new Error('session is queued'), { status: 409 })
    mode ||= session.mode
    const entry = registry.requireMode(registry.sessionWorkspace(session), mode, { provider: session.provider })
    if (!entry.pipeline && !entry.workflow) throw Object.assign(new Error(`${mode} is not a workflow`), { status: 400 })
    require('./pluginWorkflow').prepare(session, entry, { resume, prompt, promptProvenance, ...target })
    require('fs').rmSync(paths.controlFile(sessionId, config.writeDir), { force: true })
    const args = ['workflow', sessionId, '--mode', mode, '--prepared']
    if (resume) args.push('--resume')
    sessionStore.updateSession(sessionId, {
      mode, status: 'running', workflowPlugin: registry.turnDescriptor(entry),
    }, config.writeDir)
    const pid = requestSpawn(args, lock)
    if (chatInteractionStore.isUserMessage({ prompt, promptProvenance })) chatInteractionStore.recordUser(sessionId, Date.now(), config.writeDir)
    return { sessionId, mode, resume: Boolean(resume), daemonPid: pid }
  } catch (err) {
    sessionStore.recoverSession(sessionId, config.writeDir)
    throw err
  } finally { lock.release() }
}

const daemonPidOf = (sessionId) => {
  const record = readJson(paths.daemonPid(sessionId, config.writeDir), null)
  return sessionLock.ownerAlive(record) ? record.pid : null
}

const daemonPidOfAsync = async (sessionId) => {
  const record = await readJsonAsync(paths.daemonPid(sessionId, config.writeDir), null)
  return sessionLock.ownerAlive(record) ? record.pid : null
}

const BUSY = ['running', 'awaiting_input']

// A daemon killed without finalizing leaves the session busy. Only that case
// needs the lock: it is free unless a daemon is starting or still alive.
const recoverDeadDaemon = (session, daemonPid) => {
  if (!session || daemonPid || !BUSY.includes(session.status)) return session
  let lock
  try {
    lock = sessionLock.acquire(session.id, config.writeDir)
    return sessionStore.recoverSession(session.id, config.writeDir)
  } catch (err) {
    if (err.status !== 409) throw err
    return session
  } finally { lock?.release() }
}

const createWorkspace = ({ name, cwd }) =>
  workspaceStore.createWorkspace({ name, cwd }, config.writeDir)

const listWorkspaces = () => workspaceStore.listWorkspacesAsync(config.writeDir)

const getWorkspace = (workspaceId) =>
  workspaceStore.loadWorkspaceAsync(workspaceId, config.writeDir)

const updateWorkspace = (workspaceId, patch) =>
  workspaceStore.updateWorkspace(workspaceId, patch, config.writeDir)

const createSession = ({ workspaceId, provider, model, codex, grok, claude }) =>
  sessionStore.createSession({ workspaceId, provider, model, codex, grok, claude }, config.writeDir)


// Compatibility helpers use the same plugin preparation as ordinary launches.
const createTokenWasteSession = (sessionId, options) => preparePluginSession(sessionId, 'token-waste', options)
const createMemorySession = (sessionId, options) => preparePluginSession(sessionId, 'memory-extract', options)
const preparePluginSession = (sessionId, mode, options = {}) => {
  const source = sessionStore.loadSession(sessionId, config.writeDir)
  if (!source) throw Object.assign(new Error(`session not found: ${sessionId}`), { status: 404 })
  const workspace = registry.sessionWorkspace(source)
  if (!workspace) throw Object.assign(new Error(`${mode}: plugin modes need a workspace`), { status: 400 })
  const harness = registry.makeHarnessApi(workspace, source)
  return preparePluginTurn(source, registry.requireMode(workspace, mode, { harness, provider: source.provider }), harness, options)
}

const compactSession = (source, input = {}) => {
  const options = normalizeRunOptions(input)
  const { mode } = resolveNewChatTarget(source, { mode: options.targetMode })
  const workspace = registry.sessionWorkspace(source)
  const target = require('./compaction').summaryTarget(source, config.writeDir, options)
  registry.requireMode(workspace, 'new-chat', { provider: target.provider })
  const focus = options.prompt?.trim() || ''
  const prompt = focus || 'Continue from the handoff summary where the previous chat left off.'
  return spawnRun(source.id, mode === 'plan' ? 'plan' : 'run', {
    mode, prompt, images: options.images,
    promptProvenance: focus ? options.promptProvenance : {
      sections: [{ kind: 'system', label: 'Continue in new chat', text: prompt }],
    },
    handoff: { kind: 'compaction', target, focus, mode },
  })
}

const continueInNewChat = (sourceSessionId, prompt, target, images, completion) => {
  if (completion) return require('./completionContinuation').continueOnce(sourceSessionId, prompt, target, images, completion)
  const source = sessionStore.loadSession(sourceSessionId, config.writeDir)
  if (!source) throw Object.assign(new Error(`session not found: ${sourceSessionId}`), { status: 404 })
  images = imageStore.normalizeImages(sourceSessionId, images, config.writeDir)
  const workspaceId = source.workspaceId || workspaceStore.findWorkspaceByCwd(source.cwd, config.writeDir)?.id
  const next = resolveNewChatTarget(source, target)
  const created = createSession({ workspaceId, ...spawnSessionFields(source, next) })
  const { mode } = next
  const { autoName } = registry.requireMode(registry.sessionWorkspace(source), mode, { provider: next.provider })
  const session = sessionStore.updateSession(created.id, { sourceSessionId, mode }, config.writeDir)
  const run = spawnRun(session.id, mode === 'plan' ? 'plan' : 'run', { mode, prompt, images, autoName })
  return { session, run }
}

const forkSession = async (sourceSessionId, prompt = '', forkRetryKey, promptProvenance, images, target = {}) => {
  images = imageStore.normalizeImages(sourceSessionId, images, config.writeDir)
  if (typeof prompt !== 'string' || (!prompt.trim() && !images.length)) {
    throw Object.assign(new Error('prompt or images are required'), { status: 400 })
  }
  const lock = sessionLock.acquire(sourceSessionId, config.writeDir, { exclusive: true })
  try {
    sessionStore.recoverSession(sourceSessionId, config.writeDir)
    const source = sessionStore.loadSession(sourceSessionId, config.writeDir)
    if (!source) throw Object.assign(new Error(`session not found: ${sourceSessionId}`), { status: 404 })
    if (['running', 'awaiting_input', 'queued'].includes(source.status)) {
      throw Object.assign(new Error('Finish or stop the current turn before forking'), { status: 409 })
    }
    const runs = sessionStore.listRuns(sourceSessionId, config.writeDir)
    if (!runs.length) throw Object.assign(new Error('Start a conversation before forking'), { status: 400 })
    registry.assertBundledPluginEnabled(registry.sessionWorkspace(source), 'fork')
    const latest = runs.findLast(item => registry.turnMode(item.mode, item.plugin)?.kind === 'turn' || item.plugin)
    const previous = registry.turnMode(latest?.mode || replyMode(source), latest?.plugin)
    const mode = previous?.base || 'agent'
    const next = resolveModelSetting(null, { parent: source, explicit: target, mode })
    if (next.provider !== source.provider) {
      throw Object.assign(new Error('Native forks must keep the source provider; use New chat to change providers'), { status: 400 })
    }
    const entry = registry.requireMode(registry.sessionWorkspace(source), mode, { provider: source.provider })
    const workspaceId = source.workspaceId || workspaceStore.findWorkspaceByCwd(source.cwd, config.writeDir)?.id
    const { session, requestFile } = await require('./nativeFork').ensureNativeFork(source, {
      workspaceId, sessionFields: next, mode, prompt, images, retryKey: forkRetryKey,
    })
    // A persisted first run means delivery may already have happened. A lost
    // HTTP response or failed daemon launch must not resend the user's message.
    const existing = sessionStore.listRuns(session.id, config.writeDir)[0]
    if (existing) {
      if (session.fork.initialMessagePending) sessionStore.updateSession(session.id, {
        fork: { ...session.fork, initialMessagePending: false, firstRunId: existing.id },
      }, config.writeDir)
      return existing
    }
    sessionStore.updateSession(session.id, next, config.writeDir)
    return spawnRun(session.id, session.mode === 'plan' ? 'plan' : 'run', {
      mode: session.mode, prompt, images, promptProvenance, autoName: entry.autoName, forkStart: true,
      onPrepared: (run) => {
        writeJson(requestFile, { ...readJson(requestFile), firstRunId: run.id })
        sessionStore.updateSession(session.id, {
          fork: { ...session.fork, initialMessagePending: false, firstRunId: run.id },
        }, config.writeDir)
      },
    })
  } finally { lock.release() }
}

// Moves a chat to another provider or model. Unlike a native fork, the new
// session starts a fresh provider conversation and receives the whole saved
// transcript as text ahead of its first message.
const transferSession = (sourceSessionId, prompt = '', promptProvenance, images, target = {}) => {
  images = imageStore.normalizeImages(sourceSessionId, images, config.writeDir)
  if (typeof prompt !== 'string') throw Object.assign(new Error('prompt must be a string'), { status: 400 })
  const lock = sessionLock.acquire(sourceSessionId, config.writeDir, { exclusive: true })
  try {
    sessionStore.recoverSession(sourceSessionId, config.writeDir)
    const source = sessionStore.loadSession(sourceSessionId, config.writeDir)
    if (!source) throw Object.assign(new Error(`session not found: ${sourceSessionId}`), { status: 404 })
    if (['running', 'awaiting_input', 'queued'].includes(source.status)) {
      throw Object.assign(new Error('Finish or stop the current turn before moving this chat'), { status: 409 })
    }
    const runs = sessionStore.listRuns(sourceSessionId, config.writeDir)
    if (!runs.length && !source.fork) throw Object.assign(new Error('Start a conversation before moving it'), { status: 400 })
    registry.assertBundledPluginEnabled(registry.sessionWorkspace(source), 'transfer')
    const latest = runs.findLast(item => registry.turnMode(item.mode, item.plugin)?.kind === 'turn' || item.plugin)
    const previous = registry.turnMode(latest?.mode || replyMode(source), latest?.plugin)
    const mode = previous?.kind === 'turn' ? previous.id : previous?.base || 'agent'
    const next = resolveModelSetting(null, { parent: source, explicit: target, mode: previous?.base || 'agent' })
    const entry = registry.requireMode(registry.sessionWorkspace(source), mode, { provider: next.provider })
    const workspaceId = source.workspaceId || workspaceStore.findWorkspaceByCwd(source.cwd, config.writeDir)?.id
    const created = require('./fork').createFork(source, {
      workspaceId, ...next, mode,
      fork: { kind: 'transfer', sourceProvider: source.provider, sourceModel: sessionModel(source) || null },
    })
    const session = source.name == null ? created
      : sessionStore.updateSession(created.id, { name: source.name }, config.writeDir)
    const typed = Boolean(prompt.trim()) || images.length > 0
    const text = typed ? prompt
      : prompts.text('transferContinue', next.provider, sessionContext(session, mode)) || 'Continue where you left off'
    try {
      return spawnRun(session.id, mode === 'plan' ? 'plan' : 'run', {
        mode, prompt: text, images, autoName: typed && entry.autoName,
        promptProvenance: typed ? promptProvenance
          : { sections: [{ kind: 'system', label: 'Move chat instructions', text }] },
      })
    } catch (err) {
      sessionStore.updateSession(session.id, { status: 'error', archived: true, lastError: { message: err.message, at: Date.now() } }, config.writeDir)
      throw err
    }
  } finally { lock.release() }
}

// Both bundled and external modes enter through this contract.
const pluginContext = (source, session, harness, options, runId = null) => ({
  workspace: harness.workspace, session, sourceSession: source, runId,
  prompt: options.prompt || '', promptProvenance: options.promptProvenance, options,
})

const preparePluginTurn = async (source, plugin, harness, options = {}) => {
  options = normalizeRunOptions(options)
  options.images = imageStore.normalizeImages(source.id, options.images, config.writeDir)
  const target = resolveModelSetting(plugin.modelSetting, {
    workspace: harness.workspace, parent: source, explicit: options, mode: plugin.base,
  })
  registry.requireMode(harness.workspace, plugin.id, { harness, provider: target.provider })
  options = { ...options, ...target }
  let session = source
  const changedTarget = target.provider !== source.provider || target.model !== (sessionModel(source) || null) ||
    ['codex', 'grok', 'claude'].some(provider => target[provider] !== undefined && JSON.stringify(target[provider]) !== JSON.stringify(source[provider]))
  if (plugin.newSession || changedTarget) {
    const created = createSession({ workspaceId: harness.workspace.id, ...target })
    session = sessionStore.updateSession(created.id, {
      mode: plugin.id, sourceSessionId: source.id,
      ...(plugin.sessionName ? { name: plugin.sessionName } : {}),
    }, config.writeDir)
  } else if (!source.mode && !registry.onSurface(plugin, 'session')) {
    // The composer never offers this mode, so the fresh session it starts in
    // records it. Replies then stay in the mode through replyMode.
    session = sessionStore.updateSession(source.id, { mode: plugin.id }, config.writeDir)
  }
  return buildPluginTurn(source, session, plugin, harness, options)
}

const buildPluginTurn = async (source, session, plugin, harness, options) => {
  const ctx = pluginContext(source, session, harness, options)
  const built = await plugin.buildPrompt(ctx, harness)
  if (typeof built !== 'string') validatePromptDocument(built)
  const text = typeof built === 'string' ? built : built?.text
  if (typeof text !== 'string' || !text.trim()) {
    throw Object.assign(new Error(`${plugin.id}: buildPrompt returned no prompt`), { status: 400 })
  }
  const instructions = typeof plugin.instructions === 'function'
    ? await plugin.instructions(ctx, harness) : plugin.instructions
  return {
    session, prompt: text, images: options.images,
    promptProvenance: { ...(typeof built === 'string' ? options.promptProvenance : built),
      ...(options.promptProvenance?.speechToText ? { speechToText: true } : {}),
      ...(typeof options.promptProvenance?.triggerText === 'string' ? { triggerText: options.promptProvenance.triggerText } : {}),
      ...(options.promptProvenance?.promptAutomationsParsed ? { promptAutomationsParsed: true } : {}),
      ...(options.promptProvenance?.promptAutomationId ? { promptAutomationId: options.promptProvenance.promptAutomationId } : {}) },
    plugin: { ...registry.turnDescriptor(plugin, instructions), sourceSessionId: source.id, options },
  }
}

const childTurnMode = (workspace, mode, provider, expected, harness) => {
  if (!workspace || workspace.deleted) throw Object.assign(new Error('Child workspace unavailable'), { status: 404 })
  const entry = registry.requireMode(workspace, mode, { provider, harness })
  if (entry.kind === 'workflow' || entry.launch || entry.createRuntime || entry.id === 'epic') {
    throw Object.assign(new Error(`${mode} cannot run as a child turn`), { status: 400 })
  }
  if (expected) {
    if (expected.file !== entry.file || expected.base !== entry.base || expected.kind !== entry.kind ||
        expected.manifest?.id !== entry.manifest?.id || expected.manifest?.version !== entry.manifest?.version) {
      throw Object.assign(new Error(`Child mode registration changed for ${mode}`), { status: 409 })
    }
  }
  return entry
}

// The caller already allocated the child and chose its provider. Even a
// newSession mode must build its prompt on that child, in its own workspace.
const prepareChildTurn = async (session, entry, { prompt, promptProvenance, images }) => {
  const workspace = registry.sessionWorkspace(session)
  if (!workspace || workspace.deleted) throw Object.assign(new Error('Child workspace unavailable'), { status: 404 })
  const harness = registry.makeHarnessApi(workspace, session)
  const current = childTurnMode(workspace, entry.id, session.provider, entry, harness)
  const options = normalizeRunOptions({ ...targetOptions(session), mode: entry.id, prompt, promptProvenance, images })
  options.images = imageStore.normalizeImages(session.id, options.images, config.writeDir)
  const built = await buildPluginTurn(session, session, current, harness, options)
  childTurnMode(registry.sessionWorkspace(session), entry.id, session.provider, current)
  return {
    prompt: built.prompt, images: built.images, plugin: built.plugin,
    promptProvenance: { ...built.promptProvenance, messageType: 'agent' },
  }
}

const runPlugin = async (source, plugin, harness, options) => {
  if (plugin.launch) {
    const target = plugin.modelSetting && plugin.id !== 'new-chat' ? resolveModelSetting(plugin.modelSetting, {
      workspace: harness.workspace, parent: source, explicit: options, mode: plugin.base,
    }) : targetOptions(options)
    if (target.provider) registry.requireMode(harness.workspace, plugin.id, { harness, provider: target.provider })
    return plugin.launch(pluginContext(source, source, harness, { ...options, ...target }), harness)
  }
  const prepared = await preparePluginTurn(source, plugin, harness, options)
  return spawnRun(prepared.session.id, 'run', {
    mode: plugin.id, prompt: prepared.prompt, promptProvenance: prepared.promptProvenance,
    images: prepared.images,
    plugin: prepared.plugin, autoName: plugin.autoName,
  })
}

const decompose = (sessionId, options) => spawnWorkflow(sessionId, { ...options, mode: 'decompose' })

const resumeInput = (session, mode, prompt, promptProvenance) => {
  if (prompt) return { prompt, promptProvenance }
  const text = prompts.text('resume', session?.provider, sessionContext(session, mode))
  return { prompt: text, promptProvenance: { sections: [{ kind: 'system', label: 'Resume instructions', text }] } }
}

// Every mode is looked up in the registry, which also enforces deny rules.
const run = async (sessionId, input = {}, kanbanTask) => {
  const source = sessionStore.loadSession(sessionId, config.writeDir)
  if (!source) throw Object.assign(new Error(`session not found: ${sessionId}`), { status: 404 })
  assertManualTurn(source)
  const options = normalizeRunOptions(input)
  const incoming = require('../store/promptAutomations').prepare(sessionId, require('../prompt/provenance').supplied(options.prompt, options.promptProvenance), config.writeDir)
  if (options.prompt != null) options.prompt = incoming.prompt.text
  if (options.promptProvenance || incoming.stripped) options.promptProvenance = incoming.prompt
  const { prompt, runAfterSessionId, promptProvenance } = options
  const images = imageStore.normalizeImages(sessionId, options.images, config.writeDir)
  options.images = images
  if (source.status === 'queued') throw Object.assign(new Error('session is queued'), { status: 409 })
  const mode = options.mode || replyMode(source)
  const workspace = registry.sessionWorkspace(source)
  const harness = workspace ? registry.makeHarnessApi(workspace, source) : undefined
  const entry = registry.requireMode(workspace, mode, { harness, provider: source.provider })
  if (images.length && (entry.pipeline || entry.workflow || entry.createRuntime || (entry.launch && !['fork', 'transfer', 'new-chat'].includes(mode)))) {
    throw Object.assign(new Error(`Image attachments are not supported in ${mode} mode`), { status: 400 })
  }
  if (entry.createRuntime) {
    if (!harness) throw Object.assign(new Error(`${mode}: plugin modes need a workspace`), { status: 400 })
    if (runAfterSessionId) throw Object.assign(new Error(`${mode} cannot be scheduled with run after`), { status: 400 })
    const runtime = require('./pluginRuntime').resolveRuntime(workspace, mode, { provider: source.provider })
    if (!runtime.launch) throw Object.assign(new Error(`${mode}: runtime does not support launch`), { status: 400 })
    return runtime.launch(pluginContext(source, source, harness, { ...options, mode }), harness)
  }
  if (entry.launch) {
    if (!harness) throw Object.assign(new Error(`${mode}: plugin modes need a workspace`), { status: 400 })
    if (runAfterSessionId) throw Object.assign(new Error(`${mode} cannot be scheduled with run after`), { status: 400 })
    return runPlugin(source, entry, harness, { ...options, mode })
  }
  require('./delegation').assertChildRun(source, mode, { baseMode: entry.base, userFollowup: true })
  if (runAfterSessionId != null && runAfterSessionId !== '') {
    const outcome = require('./runAfter').enqueue(source, { prompt, images, mode, runAfterSessionId, promptProvenance })
    if (outcome) return { sessionId, mode, ...outcome }
  }
  if (repliesInPlace(source, entry)) {
    const plugin = entry.kind === 'plugin' ? lastPluginRun(sessionId, mode) || registry.turnDescriptor(entry) : undefined
    return spawnRun(sessionId, 'run', { mode, ...resumeInput(source, mode, prompt, promptProvenance), images, plugin })
  }
  if (entry.pipeline || entry.workflow) return spawnWorkflow(sessionId, { mode, prompt, promptProvenance, ...targetOptions(options) })
  if (entry.kind === 'plugin') {
    if (!harness) throw Object.assign(new Error(`${mode}: plugin modes need a workspace`), { status: 400 })
    return runPlugin(source, entry, harness, { ...options, mode })
  }
  if (!source.mode) sessionStore.updateSession(sessionId, { mode }, config.writeDir)
  return spawnRun(sessionId, mode === 'plan' ? 'plan' : 'run', { mode, prompt, images, promptProvenance, autoName: entry.autoName, kanbanTask })
}

const plan = (sessionId, { prompt, images }) => run(sessionId, { mode: 'plan', prompt, images })

// A run that lost the network before its agent started never delivered its
// prompt, so resuming must resend it rather than "continue".
const undeliveredRun = (sessionId, session) => {
  if (session?.status !== 'disconnected') return null
  const last = sessionStore.listRuns(sessionId, config.writeDir).at(-1)
  return last && last.status === 'disconnected' && !last.providerAgentId && (last.prompt || last.images?.length) ? last : null
}

const resume = (sessionId, { prompt, mode: requested, promptProvenance, images } = {}) => {
  const session = sessionStore.loadSession(sessionId, config.writeDir)
  assertManualTurn(session)
  if (session?.status === 'queued') {
    throw Object.assign(new Error('queued session cannot be resumed'), { status: 409 })
  }
  images = imageStore.normalizeImages(sessionId, images, config.writeDir)
  if (isWorkflowResume(session)) {
    if (images.length) throw Object.assign(new Error('Image attachments are not supported in workflow mode'), { status: 400 })
    return spawnWorkflow(sessionId, { mode: session.mode, resume: true })
  }
  const mode = requested || replyMode(session)
  const entry = registry.requireMode(registry.sessionWorkspace(session), mode, { provider: session?.provider })
  if (entry.pipeline || entry.workflow) return spawnWorkflow(sessionId, { mode, resume: true, images })
  if (entry.createRuntime) {
    throw Object.assign(new Error(`${mode} cannot resume as an ordinary turn; use the plugin's runtime operation`), { status: 400 })
  }
  const retry = !prompt && !images.length && undeliveredRun(sessionId, session)
  if (retry) return spawnRun(sessionId, 'resume', { mode: retry.mode, prompt: retry.prompt, images: retry.images, promptProvenance: retry.promptProvenance, handoff: retry.handoff, plugin: retry.plugin, userSentAt: null })
  return spawnRun(sessionId, 'resume', { mode, ...resumeInput(session, mode, prompt, promptProvenance), images, plugin: lastPluginRun(sessionId, mode) })
}

const terminate = (sessionId, intent, { delegated = false } = {}) => require('./delegation').withDeliveryLock(sessionId, () => {
  if (delegated && sessionStore.loadSession(sessionId, config.writeDir)?.delegationDetached) return { signalled: false, pid: null }
  require('../store/queuedMessageStore').clear(sessionId, config.writeDir)
  require('./delegation').cancelChild(sessionId)
  for (const run of sessionStore.listRuns(sessionId, config.writeDir)) require('./delegation').stopChildren(sessionId, run.id)
  writeJson(paths.controlFile(sessionId, config.writeDir), { intent, at: Date.now() })
  const pid = daemonPidOf(sessionId)
  const signalled = pid ? proc.signal(pid, 'SIGTERM') : false
  const status = intent === 'stop' ? 'stopped' : 'paused'
  const session = sessionStore.loadSession(sessionId, config.writeDir)
  if (session) sessionStore.updateSession(sessionId, { status, ...(session.parentRunId && !session.delegationDetached ? { stopRequestedAt: session.stopRequestedAt || Date.now() } : {}) }, config.writeDir)
  return { signalled, pid }
})

const pause = (sessionId) => {
  const session = sessionStore.loadSession(sessionId, config.writeDir)
  if (session?.status === 'queued') {
    throw Object.assign(new Error('queued session cannot be paused'), { status: 409 })
  }
  return terminate(sessionId, 'pause')
}

const stop = (sessionId, { delegated = false } = {}) => {
  const session = sessionStore.loadSession(sessionId, config.writeDir)
  if (session?.status !== 'queued') return terminate(sessionId, 'stop', { delegated })
  const runAfter = require('./runAfter')
  if (sessionLock.holds(sessionId, config.writeDir)) {
    runAfter.requestCancel(sessionId)
    return { signalled: false, pid: null }
  }
  let lock
  try {
    lock = sessionLock.acquire(sessionId, config.writeDir)
  } catch (err) {
    if (err.status !== 409) throw err
    runAfter.requestCancel(sessionId)
    writeJson(paths.controlFile(sessionId, config.writeDir), { intent: 'stop', at: Date.now() })
    const pid = daemonPidOf(sessionId)
    return { signalled: pid ? proc.signal(pid, 'SIGTERM') : false, pid }
  }
  try {
    const current = sessionStore.loadSession(sessionId, config.writeDir)
    if (!current || current.status !== 'queued') return terminate(sessionId, 'stop')
    runAfter.cancelQueued(current)
    return { signalled: false, pid: null }
  } finally { lock.release() }
}

const answer = (sessionId, qid, value) =>
  questionStore.answer(sessionId, qid, value, config.writeDir)

const steer = (sessionId, text, options = {}) => {
  const session = sessionStore.loadSession(sessionId, config.writeDir)
  if (!session) throw Object.assign(new Error(`session not found: ${sessionId}`), { status: 404 })
  assertManualTurn(session)
  if (session.status === 'queued') throw Object.assign(new Error('session is queued'), { status: 409 })
  if (registry.findMode(registry.sessionWorkspace(session), session.mode)?.steerable === false) {
    throw Object.assign(new Error(`${session.mode} sessions cannot be steered`), { status: 409 })
  }
  if (!daemonPidOf(sessionId) || !['running', 'awaiting_input'].includes(session.status)) {
    throw Object.assign(new Error('session has no running agent to steer'), { status: 409 })
  }
  if (isDelegatedChild(session)) detachDelegation(session, sessionStore.listRuns(sessionId, config.writeDir), config.writeDir)
  const images = imageStore.normalizeImages(sessionId, options.images, config.writeDir)
  const prepared = require('../store/promptAutomations').prepare(sessionId, require('../prompt/provenance').supplied(text, options.promptProvenance), config.writeDir)
  text = prepared.prompt.text
  options = { ...options, promptProvenance: prepared.prompt }
  if (prepared.prompt.promptAutomationId) {
    const run = sessionStore.listRuns(sessionId, config.writeDir).findLast(run => run.status === 'running' && !run.endedAt)
    if (run) require('../store/promptAutomations').replayStart(prepared.prompt.promptAutomationId, sessionId, run.id, config.writeDir)
    if (!text.trim() && !images.length) return { id: prepared.prompt.promptAutomationId, automationOnly: true, runId: run?.id }
  }
  return steerStore.write(sessionId, text ?? '', config.writeDir, { ...options, images })
}

const status = async (sessionId) => {
  const [loaded, pid] = await Promise.all([
    sessionStore.loadSessionAsync(sessionId, config.writeDir),
    daemonPidOfAsync(sessionId),
  ])
  if (!loaded) return null
  const session = recoverDeadDaemon(loaded, pid)
  const [runs, questions] = await Promise.all([
    sessionStore.listRunsAsync(sessionId, config.writeDir),
    questionStore.listQuestionsAsync(sessionId, config.writeDir),
  ])
  const inherited = session.fork ? require('./fork').readForkHistory(sessionId, config.writeDir) : null
  return {
    session,
    runs: [...(inherited?.runs || []), ...runs],
    questions: [...(inherited?.questions || []), ...questions],
    daemonPid: pid,
    daemonAlive: proc.isAlive(pid),
  }
}

// Lists read the persisted index immediately. The maintenance process repairs
// interrupted runs and reconciles file changes independently of page loads.
const list = async (workspaceId, { includeArchived = false, includeAttached = false, orderBy = 'createdAt', order = 'desc', limit, active, fields } = {}) => {
  await sessionIndex.whenReady()
  const options = { workspaceId, includeArchived, includeAttached, active, orderBy, order, limit, fields }
  if (workspaceId && fields === 'sidebar') return require('./sidebarSessions')(options)
  if (fields === 'jobs') return sessionIndex.query(options)
  const workspaces = new Map((await workspaceStore.listWorkspacesAsync(config.writeDir))
    .map(workspace => [workspace.id, workspace]))
  const sessions = sessionIndex.query(options)
  const sidebars = require('./sidebarPath').forSessions(sessions)
  return Promise.all(sessions.map(async session => {
    const workspace = workspaces.get(session.workspaceId)
    const lastInteractionAt = await chatInteractionStore.latest(session.id, config.writeDir)
    const sidebar = sidebars.get(session.id)
    const { sidebarOrigin, councilRunId, visionModeRunId, visionModeRole, ...row } = session
    return sessionStore.withCwd({ ...row, lastInteractionAt, ...sidebar }, workspace?.cwd || session.cwd || config.workBase, config.writeDir)
  }))
}

module.exports = {
  spawnRun,
  createWorkspace,
  listWorkspaces,
  getWorkspace,
  updateWorkspace,
  createSession,
  childTurnMode,
  prepareChildTurn,
  preparePluginTurn,
  spawnWorkflow,
  isWorkflowResume,
  createTokenWasteSession,
  createMemorySession,
  resolveNewChatTarget,
  continueInNewChat,
  compactSession,
  forkSession,
  transferSession,
  replyMode,
  repliesInPlace,
  plan,
  run,
  decompose,
  resume,
  pause,
  stop,
  answer,
  steer,
  queue: (sessionId, options) => {
    assertManualTurn(sessionStore.loadSession(sessionId, config.writeDir))
    return require('./queuedMessages').enqueue(sessionId, options)
  },
  cancelQueuedMessage: (sessionId, messageId) => require('./queuedMessages').cancel(sessionId, messageId),
  sendQueuedMessage: (sessionId, messageId) => {
    assertManualTurn(sessionStore.loadSession(sessionId, config.writeDir))
    return require('./queuedMessages').send(sessionId, messageId)
  },
  status,
  list,
  recoverDeadDaemon,
  daemonPidOfAsync,
}
