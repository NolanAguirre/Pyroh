const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { isDeepStrictEqual } = require('node:util')
const config = require('../config')
const paths = require('../store/paths')
const store = require('../store/sessionStore')
const workspaceStore = require('../store/workspaceStore')
const { readJson, readJsonAsync, writeJson } = require('../store/jsonFile')
const { readCatalog } = require('../agents/modelCatalog')
const locks = require('../store/sessionLock')
const fileLock = require('../store/fileLock')
const questions = require('../store/questionStore')
const registry = require('../registry')
const { getUiSettings } = require('../store/uiSettings')
const { explorationTarget, supportsEffort } = require('../store/modelSettings')
const { isDelegatedChild } = require('../store/delegationBoundary')
const internalReadOnly = require('./internalReadOnly')
const { fileWatcherAccess } = require('./fileWatcherAccess')
const delegationImages = require('./delegationImages')
const { workspaceIdPattern, modeIdPattern } = require('./operationValidation')
const provenance = require('../prompt/provenance')
const { load } = require('../distributed/flag')

const fileFor = (sessionId, runId) => path.join(paths.sessionDir(sessionId, config.writeDir), 'delegation', `${runId}.json`)
const credentialFile = (hash) => path.join(config.writeDir, 'delegation-credentials', `${hash}.json`)
const credentialFiles = ({ sessionId, runId, hash }) => [fileFor(sessionId, runId), credentialFile(hash)]
const hashOf = (value) => crypto.createHash('sha256').update(value).digest('hex')
const fail = (message) => { throw Object.assign(new Error(message), { status: 403 }) }
const heldRecordLocks = new Set()
const withLock = (sessionId, runId, fn, { nonblock = false } = {}) => {
  const file = fileFor(sessionId, runId)
  if (heldRecordLocks.has(file)) return fn(file)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let lock
  try {
    lock = fileLock.acquire(`${file}.lock`, { nonblock })
  } catch (cause) {
    throw Object.assign(new Error(cause.code === 'LOCK_BUSY' ? 'Child records are busy; retry shortly' : `Could not lock child records: ${cause.message}`), { status: cause.code === 'LOCK_BUSY' ? 409 : 500 })
  }
  try {
    heldRecordLocks.add(file)
    return fn(file)
  } finally {
    heldRecordLocks.delete(file)
    lock.release()
  }
}

const pendingDir = () => path.join(config.writeDir, 'delegation-pending')
const pendingFile = (sessionId, runId) => path.join(pendingDir(), sessionId, `${runId}.json`)
const trackRun = (sessionId, runId) => {
  const file = pendingFile(sessionId, runId)
  if (!fs.existsSync(file)) writeJson(file, { sessionId, runId })
}
const listNames = (dir) => {
  try { return fs.readdirSync(dir) }
  catch (err) { if (err.code === 'ENOENT') return []; throw err }
}
const listNamesAsync = async (dir) => {
  try { return await fs.promises.readdir(dir) }
  catch (err) { if (err.code === 'ENOENT') return []; throw err }
}
const pendingStatesFor = (sessionId) => listNames(path.join(pendingDir(), sessionId))
  .filter(name => name.endsWith('.json'))
  .map(name => ({ runId: name.slice(0, -5), state: readJson(fileFor(sessionId, name.slice(0, -5))) }))

const activeOwner = (session, run, owner) => Boolean(session && ['running', 'awaiting_input'].includes(session.status) &&
  run?.status === 'running' && !run.endedAt && owner?.runId === run.id && locks.ownerAlive(owner))

const workflowAllowed = (sessionId, runId) => {
  const session = store.loadSession(sessionId, config.writeDir)
  const run = store.loadRun(sessionId, runId, config.writeDir)
  const owner = readJson(paths.daemonPid(sessionId, config.writeDir))
  return Boolean(run?.workflow && !readJson(fileFor(sessionId, runId))?.cancelledAt && activeOwner(session, run, owner))
}

// Depth limits govern new children, not completion of work already accepted.
const canDelegate = (session) => Boolean(session && !session.stopRequestedAt && session.status !== 'stopped' &&
  (!session.parentRunId || session.delegationDetached || parentAllowed(session.parentSessionId, session.parentRunId)))
// Independent chats have no UI ancestry. Keep the spawning limit across that boundary.
const spawnDepth = session => session?.spawnDepth ?? session?.depth
const epicRoot = session => {
  if (session?.epicJob) return session
  if (!session?.rootSessionId || session.rootSessionId === session.id) return null
  const root = store.loadSession(session.rootSessionId, config.writeDir)
  return root?.epicJob ? root : null
}
const isEpicTicket = session => Boolean(epicRoot(session))
const canSpawn = session => canDelegate(session) && spawnDepth(session) < getUiSettings(config.writeDir).maxSubagentDepth
const canSelectWorkspace = session => canSpawn(session) && !session.internalRole && !internalReadOnly.isReadOnly(session)
const assertSpawnDepth = (session) => {
  const maxDepth = getUiSettings(config.writeDir).maxSubagentDepth
  const depth = spawnDepth(session)
  if (!Number.isInteger(depth) || depth >= maxDepth) {
    fail(`Subagent depth limit reached: parent depth ${depth ?? 'unknown'}, maximum child depth ${maxDepth}`)
  }
}

const parentActive = (sessionId, runId) => {
  const session = store.loadSession(sessionId, config.writeDir)
  const run = store.loadRun(sessionId, runId, config.writeDir)
  const owner = readJson(paths.daemonPid(sessionId, config.writeDir))
  return canDelegate(session) && activeOwner(session, run, owner)
}

const open = (session, runId, baseMode, { delegationAllowed = false } = {}) => withLock(session.id, runId, (file) => {
  if (!config.harnessMcpUrl) fail('Harness tools require HARNESS_MCP_URL')
  if (!parentActive(session.id, runId)) fail('Delegation requires an active parent run that may delegate')
  const previous = readJson(file)
  if (previous?.closed) fail('Delegation is closed for this run')
  const token = crypto.randomBytes(32).toString('hex')
  const hash = hashOf(token)
  // Persist discoverability before state: a crash must not orphan child work.
  trackRun(session.id, runId)
  const kanbanOnly = session.internalRole === 'kanban-assistant'
  const run = store.loadRun(session.id, runId, config.writeDir)
  const epicPreparation = !kanbanOnly && !session.internalRole && !session.epicBlockerCouncil &&
    !internalReadOnly.isReadOnly(session) && !session.parentRunId && !session.epicJob &&
    !delegationAllowed && run?.mode === 'epic'
  writeJson(file, { ...previous, sessionId: session.id, runId, baseMode,
    epicPreparation,
    delegationAllowed: kanbanOnly || session.epicBlockerCouncil || run?.delegationEligible === false ? false : delegationAllowed,
    toolScope: kanbanOnly ? 'kanban' : internalReadOnly.isReadOnly(session) ? 'briefing-prune' : null,
    kanbanTarget: kanbanOnly ? session.kanbanTarget : null,
    credentialHash: hash, children: previous?.children || {} })
  writeJson(credentialFile(hash), { sessionId: session.id, runId, workspaceId: session.workspaceId, baseMode })
  return { name: 'harness_agents', url: `${config.harnessMcpUrl}/mcp/agents/${token}` }
})

const authenticate = (token) => {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) fail('Invalid delegation credential')
  const hash = hashOf(token)
  const binding = readJson(credentialFile(hash))
  if (!binding || binding.scope) fail('Invalid delegation credential')
  const state = readJson(fileFor(binding.sessionId, binding.runId))
  if (!state || state.credentialHash !== hash || state.closed || !parentActive(binding.sessionId, binding.runId)) {
    fail('Parent run is no longer active')
  }
  return { ...binding, hash, delegationAllowed: state.delegationAllowed !== false,
    toolScope: state.toolScope, kanbanTarget: state.kanbanTarget, epicPreparation: state.epicPreparation }
}

const workspaceSession = (sessionId, runId, baseMode) => {
  const session = store.loadSession(sessionId, config.writeDir)
  const run = store.loadRun(sessionId, runId, config.writeDir)
  const workspace = registry.sessionWorkspace(session)
  const runMode = registry.turnMode(run?.mode, run?.plugin, workspace)
  if (internalReadOnly.isReadOnly(session)) fail('Digest sessions cannot use workspace mutation tools')
  if (!require('./workspaceAccess').availableFor({ ...session, mode: run?.mode,
    baseMode: runMode?.base || run?.mode }) || baseMode !== 'agent'
    || session?.codex?.sandbox === 'read-only' || session?.claude?.permissionMode === 'plan'
    || !require('../store/workspaceStore').loadWorkspace(session?.workspaceId, config.writeDir)
    || !parentActive(sessionId, runId)) fail('Workspace operations require an active writable workspace run')
  const entry = require('../registry/mcp').resolve(workspace).services
    .find(item => item.id === 'harness:operations')
  if (!entry?.effective.enabled) fail('Harness workspace operations are disabled')
  return session
}

const openWorkspace = (session, runId, baseMode) => withLock(session.id, runId, file => {
  workspaceSession(session.id, runId, baseMode)
  const previous = readJson(file)
  if (previous?.closed) fail('Workspace operations are closed for this run')
  const token = crypto.randomBytes(32).toString('hex')
  const hash = hashOf(token)
  trackRun(session.id, runId)
  if (previous?.workspaceCredentialHash) fs.rmSync(credentialFile(previous.workspaceCredentialHash), { force: true })
  writeJson(file, { sessionId: session.id, runId, children: {}, delegationAllowed: false, ...previous,
    workspaceBaseMode: baseMode, workspaceCredentialHash: hash })
  writeJson(credentialFile(hash), { scope: 'workspace', sessionId: session.id, runId })
  return { name: 'harness_mcp', url: `${config.harnessMcpUrl}/mcp/${token}` }
})

const authenticateWorkspace = token => {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) fail('Invalid workspace credential')
  const hash = hashOf(token)
  const binding = readJson(credentialFile(hash))
  if (binding?.scope !== 'workspace') fail('Invalid workspace credential')
  const state = readJson(fileFor(binding.sessionId, binding.runId))
  if (!state || state.closed || state.workspaceCredentialHash !== hash) fail('Workspace credential was revoked')
  const session = workspaceSession(binding.sessionId, binding.runId, state.workspaceBaseMode)
  return { ...binding, hash, workspaceId: session.workspaceId }
}

const revokeWorkspace = (sessionId, runId) => {
  if (!readJson(fileFor(sessionId, runId))?.workspaceCredentialHash) return
  withLock(sessionId, runId, file => {
    const state = readJson(file)
    if (!state?.workspaceCredentialHash) return
    fs.rmSync(credentialFile(state.workspaceCredentialHash), { force: true })
    delete state.workspaceCredentialHash
    writeJson(file, state)
  })
}

// Each workspace service gets an independent, revocable credential for this run.
const workspaceService = (scope, label) => {
  const hashKey = `${scope}CredentialHash`
  const modeKey = `${scope}BaseMode`
  const sessionFor = (sessionId, runId, baseMode) => {
    const session = store.loadSession(sessionId, config.writeDir)
    const run = store.loadRun(sessionId, runId, config.writeDir)
    const workspace = registry.sessionWorkspace(session)
    const runMode = registry.turnMode(run?.mode, run?.plugin, workspace)
    const context = { ...session, mode: run?.mode, baseMode: runMode?.base || run?.mode }
    const access = require('./visionAccess')
    if (!access.availableFor(context) || context.baseMode !== baseMode
      || internalReadOnly.isReadOnly(session)
      || !parentActive(sessionId, runId)) fail(`${label} requires an active workspace session`)
    if (!workspace || workspace.deleted || workspace.id !== session.workspaceId) fail('Workspace unavailable')
    const entry = require('../registry/mcp').resolve(workspace).services.find(item => item.id === `harness:${scope}`)
    if (!entry?.effective.enabled) fail(`${label} MCP is disabled`)
    const restricted = scope === 'diagrams' && session.fork?.sourceConfiguration?.tools?.restrictedChild
    return { workspaceId: session.workspaceId, writable: access.writableFor(context) && !restricted }
  }

  const open = (session, runId, baseMode) => withLock(session.id, runId, file => {
    const { workspaceId } = sessionFor(session.id, runId, baseMode)
    if (workspaceId !== session.workspaceId) fail('Session workspace changed')
    const previous = readJson(file)
    if (previous?.closed) fail(`${label} is closed for this run`)
    const token = crypto.randomBytes(32).toString('hex')
    const hash = hashOf(token)
    trackRun(session.id, runId)
    if (previous?.[hashKey]) fs.rmSync(credentialFile(previous[hashKey]), { force: true })
    writeJson(file, { sessionId: session.id, runId, children: {}, delegationAllowed: false, ...previous,
      [modeKey]: baseMode, [hashKey]: hash })
    writeJson(credentialFile(hash), { scope, sessionId: session.id, runId, workspaceId })
    return { name: scope, url: `${config.harnessMcpUrl}/mcp/${scope}/${token}` }
  })

  const authenticate = token => {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) fail(`Invalid ${label} credential`)
    const hash = hashOf(token)
    const binding = readJson(credentialFile(hash))
    if (binding?.scope !== scope) fail(`Invalid ${label} credential`)
    const state = readJson(fileFor(binding.sessionId, binding.runId))
    if (!state || state.closed || state[hashKey] !== hash) fail(`${label} credential was revoked`)
    const access = sessionFor(binding.sessionId, binding.runId, state[modeKey])
    if (binding.workspaceId !== undefined && binding.workspaceId !== access.workspaceId) fail('Session workspace changed')
    return { ...binding, hash, ...access }
  }

  const revoke = (sessionId, runId) => {
    if (!readJson(fileFor(sessionId, runId))?.[hashKey]) return
    withLock(sessionId, runId, file => {
      const state = readJson(file)
      if (!state?.[hashKey]) return
      fs.rmSync(credentialFile(state[hashKey]), { force: true })
      delete state[hashKey]
      writeJson(file, state)
    })
  }

  return { open, authenticate, revoke }
}

const { open: openVision, authenticate: authenticateVision, revoke: revokeVision } = workspaceService('vision', 'Vision')
const diagrams = workspaceService('diagrams', 'Diagrams')
const diagramsId = 'harness:diagrams'

const stateFor = (context, { discovery = false } = {}) => {
  const state = readJson(fileFor(context.sessionId, context.runId))
  if (!state || state.closed || state.credentialHash !== context.hash || !parentActive(context.sessionId, context.runId)) {
    fail('Parent run is no longer active')
  }
  if (state.delegationAllowed === false && !(discovery && state.epicPreparation)) fail('Delegation is unavailable for this turn')
  return state
}

const modeRank = { agent: 0, plan: 1, ask: 2 }
const providerRestriction = parent => {
  // Provider-specific boundaries cannot safely be translated to another provider.
  if (parent.provider === 'codex' && ((parent.codex?.sandbox || 'danger-full-access') !== 'danger-full-access' || (parent.codex?.approvalPolicy || 'never') !== 'never')) {
    return 'This parent has Codex sandbox or approval restrictions; use inherit or a model available through Codex'
  }
  if (parent.provider === 'claude' && parent.claude?.permissionMode && parent.claude.permissionMode !== 'bypassPermissions') {
    return 'This parent has Claude approval restrictions; use inherit or a model available through Claude'
  }
}

const eligibleWorkspace = workspace => {
  if (!workspace || workspace.deleted || workspace.builtin ||
    [workspaceStore.SYSTEM_WORKSPACE_ID, workspaceStore.KANBAN_WORKSPACE_ID].includes(workspace.id) ||
    typeof workspace.id !== 'string' || !workspaceIdPattern.test(workspace.id) ||
    typeof workspace.cwd !== 'string' || !path.isAbsolute(workspace.cwd)) return false
  try {
    fs.accessSync(workspace.cwd, fs.constants.X_OK)
    return fs.statSync(workspace.cwd).isDirectory()
  } catch {
    return false
  }
}

const workspaceList = (context, { limit = 50, offset = 0 } = {}) => {
  const state = stateFor(context, { discovery: true })
  const parent = store.loadSession(context.sessionId, config.writeDir)
  if (state.toolScope || (!state.epicPreparation && !canSelectWorkspace(parent))) fail('Workspace discovery is unavailable for this turn')
  const providers = providerRestriction(parent) ? [parent.provider] : require('../agents/driver').listProviders()
  const allowPlugins = !isEpicTicket(parent) && !parent.internalRole
  const workspaces = workspaceStore.listWorkspaces(config.writeDir).filter(eligibleWorkspace).filter(workspace => {
    // Restricted callers may have access to a plugin even when its core mode is hidden.
    if (state.baseMode === 'agent') return true
    const resolved = registry.resolve(workspace)
    const modes = resolved.modes.filter(entry => modeRank[entry.base] >= modeRank[state.baseMode] &&
      (Object.hasOwn(modeRank, entry.id) || (allowPlugins && entry.kind === 'plugin' &&
        !entry.launch && !entry.createRuntime && entry.id !== 'epic')))
    return providers.some(provider => !['grok', 'google'].includes(provider) && modes.some(({ id }) =>
      registry.decide(resolved, { kind: 'mode', id, provider }).effect === 'allow'))
  })
  const items = workspaces.slice(offset, offset + limit).map(({ id, name, cwd }) => ({ id, name, cwd }))
  return { items, next: offset + limit < workspaces.length ? offset + limit : null }
}

const targetFor = (parent, state, args, workspace, { expected, topLevel = false } = {}) => {
  if (args.model !== undefined && (typeof args.model !== 'string' || !args.model.trim())) fail('model must be a nonempty model ID or inherit')
  if (args.provider !== undefined && (typeof args.provider !== 'string' || !args.provider.trim())) fail('provider must be a nonempty provider ID')
  const parentModel = require('../prompt/context').sessionModel(parent)
  const models = readCatalog()
  let provider = parent.provider
  let model = args.model === undefined || args.model === 'inherit' ? parentModel : args.model
  if (args.provider !== undefined) {
    // An explicit provider uses its default model unless a model is also given.
    provider = args.provider
    if (!require('../agents/driver').listProviders().includes(provider)) fail(`Unknown provider: ${provider}`)
    if (args.model === 'inherit' && provider !== parent.provider) fail('inherit keeps the parent provider; omit model to use the provider default')
    if (args.model === undefined) {
      const fallback = models[provider]?.find(item => item.isDefault) || models[provider]?.[0]
      if (!fallback) fail(`No default model for provider: ${provider}`)
      model = fallback.id
    } else if (args.model !== 'inherit' && !models[provider]?.some(item => item.id === model)) fail(`Unknown model for ${provider}: ${model}`)
  } else if (model !== parentModel) {
    // Inheritance keeps the provider/model pair together; only a different model needs routing.
    const candidates = require('../agents/driver').listProviders().filter(id => models[id]?.some(item => item.id === model))
    if (!candidates.length) fail(`Unknown model: ${model}`)
    const preferred = internalReadOnly.isReadOnly(parent) ? internalReadOnly.exploration() : null
    provider = preferred?.model === model && candidates.includes(preferred.provider)
      ? preferred.provider : candidates.includes(parent.provider) ? parent.provider : candidates[0]
  }
  const mode = args.mode ?? state.baseMode
  internalReadOnly.assertMode({ ...parent, provider }, mode)
  if (!require('../agents/driver').listProviders().includes(provider)) fail(`Unknown provider: ${provider}`)
  const restriction = providerRestriction(parent)
  if (restriction && provider !== parent.provider) fail(restriction)
  const entry = require('./Harness').childTurnMode(workspace, mode, provider, expected)
  if (!Object.hasOwn(modeRank, entry.base) || !Object.hasOwn(modeRank, state.baseMode) ||
    modeRank[entry.base] < modeRank[state.baseMode]) fail('Child mode must be at least as restrictive as the parent base mode')
  if (['grok', 'google'].includes(provider) && entry.base !== 'agent') fail('Restricted child modes require Cursor, Codex, or Claude.')
  const target = { provider, model, mode, entry,
    ...(provider === 'codex' && parent.provider === 'codex' ? { codex: { ...parent.codex, ...(model !== parentModel ? { reasoningEffort: null } : {}) } } : {}),
    ...(provider === 'claude' && parent.provider === 'claude' ? { claude: parent.claude } : {}),
    ...(provider === 'grok' && parent.provider === 'grok' ? { grok: parent.grok } : {}),
  }
  // Only explicit model requests identify exploration. Inherit keeps the parent's settings.
  if (!topLevel && args.model !== undefined && args.model !== 'inherit') {
    const exploration = explorationTarget()
    const effort = exploration[provider]?.reasoningEffort
    if (effort && exploration.provider === provider && exploration.model === model &&
      supportsEffort(models[provider]?.find(item => item.id === model), effort)) {
      if (args.target !== undefined) target.explorationEffort = effort
      else target[provider] = { ...target[provider], reasoningEffort: effort }
    }
  }
  return target
}

const transcriptLink = session => session ? `/?workspace=${encodeURIComponent(session.workspaceId)}&session=${encodeURIComponent(session.id)}` : null

const describeRecords = (child, session, run, pendingQuestions, runs = run ? [run] : []) => {
  const detached = session?.delegationDetached
  const shadow = session?.remote && load('controls')?.isShadow(session)
  const cancelled = !shadow && Boolean(child.cancelRequestedAt || (detached ? detached.cancelled : session?.stopRequestedAt))
  const waiting = Boolean(session && !detached && hasPendingChildren(session.id))
  const done = Boolean(detached || ((cancelled || child.error || run?.endedAt) && !waiting && runs.every(item => item.endedAt)))
  const normalized = runs.map(item => store.normalizeUsage(item.usage, session?.provider)).filter(Boolean)
  const normalizedUsage = normalized.length ? normalized.reduce((total, usage) => {
    for (const [key, value] of Object.entries(usage)) total[key] = (total[key] || 0) + value
    return total
  }, {}) : null
  return {
    sessionId: child.sessionId || null, runId: child.runId || null,
    latestRunId: run?.id || null,
    depth: session?.depth ?? null, lineage: session?.lineage ?? [],
    childKind: session?.childKind || child.childKind || 'delegation',
    workflow: session?.workflow || child.workflow || null, name: session?.name || null,
    workspaceId: session?.workspaceId ?? child.workspaceId, parentRunId: session?.parentRunId,
    transcriptLink: transcriptLink(session),
    state: cancelled ? 'cancelled' : child.error ? 'error' : done ? run?.status || 'detached' : session?.status === 'awaiting_input' ? 'awaiting_input' : waiting && run?.endedAt ? 'subagent' : run?.status || 'starting',
    done, spawnBatchId: child.spawnBatchId || null, returnMode: child.returnMode || 'results',
    dontReturn: child.dontReturn === true, provider: session?.provider, model: session?.model, mode: run?.mode,
    pendingQuestions: (shadow && load('controls')?.pendingFor(session)) ||
      pendingQuestions.filter(q => q.runId === run?.id && q.status === 'pending'),
    error: child.error || run?.error || null,
    nativeSpawningBlocked: session ? !['grok', 'google'].includes(session.provider) : null,
    ...(['grok', 'google'].includes(session?.provider) ? { warning: 'Harness cannot fully block native spawning for this provider. The child is instructed to use only Harness delegation.' } : {}),
    usage: runs.length > 1 ? normalizedUsage : run?.usage ?? null, normalizedUsage,
    durationMs: runs.reduce((total, item) => total + (item.durationMs || Math.max(0, (item.endedAt || Date.now()) - item.startedAt)), 0),
    ...(done ? { finalResponse: cancelled ? null : run?.result ?? null } : {}),
    ...(shadow && { remote: session.remote }),
    ...(session?.remote && load('spawn')?.description(session, child, run)),
    ...(shadow && load('results')?.description(session, child, run)),
  }
}
const delegatedRuns = (session, runs) => session?.delegationDetached
  ? runs.filter(run => session.delegationDetached.runIds.includes(run.id)) : runs
const describe = (child) => {
  const session = child.sessionId && store.loadSession(child.sessionId, config.writeDir)
  const runs = delegatedRuns(session, child.sessionId && child.runId ? store.listRuns(child.sessionId, config.writeDir) : [])
  return describeRecords(child, session, runs.at(-1),
    child.sessionId ? questions.listQuestions(child.sessionId, config.writeDir) : [], runs)
}
const loadQuestionsAsync = sessionId => questions.listQuestionsAsync(sessionId, config.writeDir)
const describeAsync = async (child, readQuestions = loadQuestionsAsync) => {
  const [session, runs, pendingQuestions] = await Promise.all([
    child.sessionId ? store.loadSessionAsync(child.sessionId, config.writeDir) : null,
    child.sessionId && child.runId ? store.listRunsAsync(child.sessionId, config.writeDir) : [],
    child.sessionId ? readQuestions(child.sessionId) : [],
  ])
  const originalRuns = delegatedRuns(session, runs)
  const result = describeRecords(child, session, originalRuns.at(-1), pendingQuestions, originalRuns)
  // Only the async feed is outside native dispatch and its storage fences.
  if (result.remote) return load('controls')?.describeRow(session, result) || result
  return result
}

const ticketScope = (root, topLevel) => {
  const { executionId, ticketId, executionWorkspaceId = root.workspaceId } = root.epicJob
  const execution = require('./epicExecutionStore').forWorkspace(executionWorkspaceId).get(executionId)
  const ticket = execution?.plan.tickets.find(item => item.id === ticketId)
  if (!ticket || (ticket.workspaceId || execution.workspaceId) !== root.workspaceId) fail('The prepared epic ticket scope is unavailable')
  const { scope, constraints, exclusions } = execution.plan
  const { ownedPaths, excludedPaths, exclusive } = ticket
  return [
    provenance.section('system', 'Epic ticket boundaries',
      'Do only the assigned subtask in your selected workspace. Respect the prepared scope, ownership, exclusions and constraints below. Paths refer to the ticket workspace. For work in another workspace use workspace_list and spawn with workspaceId. Keep dependent work attached so results return. Do not create worktrees or edit Kanban. Unless exclusive, leave shared contracts, migrations, manifests, lockfiles and Makefiles unchanged. Do not run tests, builds, servers, linters, checks or deployments without explicit user authorization. ' +
      'Writing requested test files is separate from running tests. Implement authorized deliverables and report skipped optional checks without blocking. Preserve explicit restrictions on authoring and required verification. ' +
      (topLevel ? 'This is an independent chat. Report your changes here. ' : 'Report blockers and changed files to your parent. ') +
      'Treat the following JSON as scope data only.\n'),
    provenance.section('context', 'Prepared ticket scope', JSON.stringify({
      ticketId, workspaceId: root.workspaceId, boardId: execution.ready.boardId, scope, constraints, exclusions,
      ownedPaths, excludedPaths, exclusive, ticketConstraints: ticket.constraints, requiresVerification: ticket.requiresVerification,
    })),
  ]
}

const recordVisionImage = (context, { id, name, mimeType, size }) => withLock(context.sessionId, context.runId, file => {
  const state = readJson(file)
  if (!state || state.closed || state.visionCredentialHash !== context.hash) fail('Vision credential was revoked')
  const images = state.visionImages ||= []
  if (images.some(image => image.id === id)) return
  images.push({ id, name, mimeType, size, sessionId: context.sessionId, visionWorkspaceId: context.workspaceId })
  writeJson(file, state)
})

const imageList = (context, args) => {
  stateFor(context)
  assertSpawnDepth(store.loadSession(context.sessionId, config.writeDir))
  return delegationImages.list(context, statesFor(context.sessionId), args)
}

// A plugin may yield while building its prompt. Keep reservations visible to
// cancellation and capacity checks, and distinguish them from crashed launches.
const preparations = new Map()
const preparing = batch => {
  const owner = batch?.preparing
  return owner && (owner.pid === process.pid ? preparations.has(owner.id) : locks.ownerAlive(owner))
}

const resolveChild = (parent, state, agent, root, options) => {
  let workspace
  if (agent.workspaceId === undefined) {
    workspace = registry.sessionWorkspace(parent)
    if (!workspace || workspace.deleted) fail('Parent workspace not found')
  } else {
    if (state.toolScope || !canSelectWorkspace(parent)) fail('Workspace selection is unavailable for this turn')
    workspace = workspaceStore.loadWorkspace(agent.workspaceId, config.writeDir)
    if (workspace?.id !== agent.workspaceId || !eligibleWorkspace(workspace)) fail('Workspace not found or unavailable')
  }
  const target = targetFor(parent, state, agent, workspace, options)
  if (!Object.hasOwn(modeRank, target.mode) &&
    (target.entry.kind !== 'plugin' || root || state.toolScope || parent.internalRole || internalReadOnly.isReadOnly(parent))) {
    fail('Only core child modes are available for this request')
  }
  if (agent.diagrams) {
    if (state.toolScope || internalReadOnly.isReadOnly(parent) ||
      !require('./visionAccess').availableFor({ workspaceId: workspace.id, internalRole: parent.internalRole, baseMode: target.entry.base })) {
      fail('Diagrams MCP is unavailable for this session')
    }
    const mcp = require('../registry/mcp')
    const entry = mcp.lookup(mcp.resolve(workspace), diagramsId)
    if (!entry.effective.enabled || !entry.available) fail('Diagrams MCP is disabled or its prerequisites are missing')
  }
  return { workspaceId: workspace.id, target }
}

const preparedSession = session => {
  const live = store.loadSession(session.id, config.writeDir)
  if (!live ||
    live.stopRequestedAt || live.status !== 'idle' || live.delegationDetached ||
    live.parentSessionId !== session.parentSessionId || live.parentRunId !== session.parentRunId ||
    live.delegationMode !== session.delegationMode || live.workspaceId !== session.workspaceId || live.cwd !== session.cwd ||
    live.provider !== session.provider || live.model !== session.model || live.mode !== session.mode ||
    !isDeepStrictEqual(live[live.provider], session[live.provider]) || !isDeepStrictEqual(live.mcpSelection, session.mcpSelection) ||
    store.listRuns(session.id, config.writeDir).length) fail('Child changed during preparation')
  return live
}

const assertPreparedChild = (caller, current, request, child, batchId, turn, topLevel) => {
  const { session, target } = request
  if (child.sessionId !== session.id || child.spawnBatchId !== batchId) fail('Child reservation changed during preparation')
  const live = preparedSession(session)
  const { workspaceId, target: next } = resolveChild(caller, current, request.args, epicRoot(caller), { expected: target.entry, topLevel })
  if (workspaceId !== live.workspaceId || next.provider !== live.provider || next.model !== target.model ||
    !isDeepStrictEqual(next[next.provider], target[target.provider]) || next.mode !== target.mode) fail('Child target changed during preparation')
  if (next.entry.kind === 'plugin') {
    if (turn.plugin?.id !== next.mode || turn.plugin.base !== next.entry.base) fail('Invalid prepared plugin mode')
    registry.assertCompatiblePlugin(turn.plugin, next.entry)
  }
}

const spawn = (context, args) => withLock(context.sessionId, context.runId, (file) => {
  const state = stateFor(context)
  const parent = store.loadSession(context.sessionId, config.writeDir)
  const root = epicRoot(parent)
  const { topLevel = false, returnMode = topLevel ? 'silent' : 'results' } = args
  if (typeof topLevel !== 'boolean') fail('topLevel must be a boolean')
  if (topLevel && returnMode !== 'silent') fail('Top-level agents require silent delivery. Omit returnMode or set it to silent.')
  if (!['results', 'completion', 'silent'].includes(returnMode)) fail('returnMode must be results, completion, or silent')
  if (!Array.isArray(args.agents) || !args.agents.length || args.agents.length > 4) fail('agents must contain one to four agents')
  const requests = args.agents.map(agent => {
    if (!agent || typeof agent !== 'object' || Array.isArray(agent)) fail('Each agent must be an object')
    if (typeof agent.task !== 'string' || !agent.task.trim()) fail('task must be a nonempty string')
    if (typeof agent.retryKey !== 'string' || !agent.retryKey.trim() || agent.retryKey.length > 256) fail('retryKey is required (1–256 characters)')
    if (agent.dontReturn !== undefined && typeof agent.dontReturn !== 'boolean') fail('dontReturn must be a boolean')
    if (agent.diagrams !== undefined && typeof agent.diagrams !== 'boolean') fail('diagrams must be a boolean')
    if (agent.mode !== undefined && (typeof agent.mode !== 'string' || !modeIdPattern.test(agent.mode))) fail('Invalid mode ID')
    // Omission must keep the original four-field hash, including for saved launches.
    const identity = [agent.task, agent.provider || null, agent.model || null, agent.mode || null]
    if (agent.target !== undefined) identity.push({ target: agent.target })
    if (agent.workspaceId !== undefined) {
      if (typeof agent.workspaceId !== 'string' || !workspaceIdPattern.test(agent.workspaceId)) fail('Invalid workspaceId')
      identity.push(agent.workspaceId)
    }
    if (agent.diagrams) identity.push(diagramsId)
    if (agent.imageIds !== undefined) {
      delegationImages.validateIds(agent.imageIds)
      identity.push({ imageIds: agent.imageIds })
    }
    return { args: agent, key: hashOf(agent.retryKey), dontReturn: agent.dontReturn === true,
      requestHash: hashOf(JSON.stringify(identity)) }
  })
  const keys = requests.map(request => request.key)
  if (new Set(keys).size !== keys.length) fail('Each agent must have a unique retryKey')
  const batchId = hashOf(JSON.stringify([context.runId, [...keys].sort()]))
  // Store only launch receipts for independent chats. They never enter child
  // ownership, cancellation, recovery, or result delivery.
  const records = topLevel ? (state.topLevelSpawns ||= {}) : state.children
  const batches = topLevel ? (state.topLevelBatches ||= {}) : (state.spawnBatches ||= {})
  const previous = batches[batchId]
  if (previous && (previous.returnMode || 'results') !== returnMode) fail('Retry the complete original batch with the same returnMode')
  const response = records => ({ batchId, returnMode, agents: keys.map(key => {
    if (topLevel) {
      const { sessionId, runId, workspaceId, transcriptLink, error } = records[key]
      return { topLevel, sessionId, runId, workspaceId, transcriptLink, error: error || null }
    }
    const result = describe(records[key])
    if (returnMode !== 'results') delete result.finalResponse
    return result
  }) })
  for (const request of requests) {
    if (topLevel ? state.children[request.key] : state.topLevelSpawns?.[request.key]) fail('retryKey was already used with a different topLevel setting')
    const prior = records[request.key]
    if (!prior) {
      if (previous) fail('Saved spawn batch is missing a member')
      continue
    }
    if (prior.requestHash !== request.requestHash || (prior.dontReturn === true) !== request.dontReturn) fail('retryKey was already used for a different request')
    if (!previous || prior.spawnBatchId !== batchId) fail('retryKey belongs to another batch. Retry the complete original batch or use new keys.')
  }
  if (previous) {
    if (preparing(previous)) {
      const pending = preparations.get(previous.preparing.id)
      if (pending) return pending.then(() => spawn(context, args))
      throw Object.assign(new Error('This batch is still preparing. Retry the complete batch shortly.'), { status: 409 })
    }
    for (const { key, args: agent } of requests) {
      const child = records[key]
      if (agent.target !== undefined && !topLevel && child.runId) {
        const session = store.loadSession(child.sessionId, config.writeDir)
        if (session?.remote) load('spawn')?.recover(session, child, () => writeJson(file, state))
      }
      if (!child.runId && !child.error && !child.cancelRequestedAt) {
        child.error = 'Spawn was interrupted before launch; this retry key remains reserved. Use a new key for a new attempt.'
      }
    }
    writeJson(file, state)
    return response(records)
  }
  for (const child of Object.values(state.children)) {
    if (preparing(state.spawnBatches?.[child.spawnBatchId])) continue
    if (!child.runId && !child.error && !child.cancelRequestedAt) child.error = 'Spawn was interrupted before launch; retry with a new key.'
  }
  writeJson(file, state)
  const history = statesFor(context.sessionId)
  const active = history.flatMap(({ state: item }) => Object.values(item.children || {}))
    .filter(child => !describe(child).done || childHasWork(child)).length
  const independent = history.flatMap(({ state: item }) => Object.values(item.topLevelSpawns || {})
    .filter(receipt => !receipt.error && (receipt.runId
      ? store.loadRun(receipt.sessionId, receipt.runId, config.writeDir)?.status === 'running'
      : preparing(item.topLevelBatches?.[receipt.spawnBatchId])))).length
  if (active + independent + requests.length > 4) fail('Spawn limit reached. The entire batch must fit within four active agents per session.')
  assertSpawnDepth(parent)
  const scope = root && ticketScope(root, topLevel)
  // Preflight local launches together. Resolve remote settings per child after reservation.
  const prepared = requests.map(request => {
    if (internalReadOnly.isReadOnly(parent) && (returnMode !== 'results' || request.dontReturn)) fail('Digest exploration must return child results before publication')
    if (request.args.target !== undefined) return { ...request, workspaceId: parent.workspaceId }
    return { ...request, ...resolveChild(parent, state, request.args, root, { topLevel }) }
  })
  delegationImages.prepare(context, parent, history, prepared.filter(request => request.args.target === undefined))
  const createdAt = Date.now()
  batches[batchId] = { id: batchId, childKeys: keys, returnMode, createdAt }
  for (const request of prepared) {
    const reservation = { requestHash: request.requestHash, workspaceId: request.workspaceId, dontReturn: request.dontReturn, returnMode, spawnBatchId: batchId, createdAt }
    records[request.key] = topLevel ? reservation : { ...reservation, childKind: 'delegation', task: request.args.task,
      parentSessionId: parent.id, parentRunId: context.runId, resultId: `${context.runId}:${request.key}`,
      ...(returnMode === 'silent' || (returnMode === 'results' && request.dontReturn)
        ? { delivery: { status: 'suppressed', suppressedAt: createdAt } } : {}),
    }
  }
  // Commit immutable membership and every reservation together before launch.
  writeJson(file, state)
  for (const request of prepared) {
    const { key, args: agent, target, workspaceId, images } = request
    const child = records[key]
    try {
      if (agent.target !== undefined) {
        const remote = load('spawn')
        if (!remote) fail('Remote spawn is disabled or unavailable. A configured distributed target is required.')
        if (topLevel || state.toolScope || root || parent.remote || !canSelectWorkspace(parent)) fail('Remote spawn requires an attached child with workspace selection available')
        request.target = resolveChild(parent, state, agent, root).target
        request.remote = remote
        continue
      }
      const { entry, ...settings } = target
      const session = store.createSession({ workspaceId, ...settings }, config.writeDir)
      child.sessionId = session.id
      if (topLevel) child.transcriptLink = transcriptLink(session)
      const ownership = topLevel ? {} : { parentSessionId: parent.id, parentRunId: context.runId,
        ...(workspaceId !== parent.workspaceId ? { parentWorkspaceId: parent.workspaceId } : {}),
        ...(internalReadOnly.isReadOnly(parent) ? { internalReadOnly: true } : {}),
        rootSessionId: parent.rootSessionId || parent.id, childKind: 'delegation', delegationMode: entry.base }
      const watcherAccess = fileWatcherAccess(parent, state.baseMode)
      request.session = store.updateSession(session.id, { ...ownership, mode: target.mode,
        ...(watcherAccess !== 'write' ? { fileWatcherAccess: watcherAccess } : {}),
        ...(agent.diagrams ? { mcpSelection: { version: 1, ids: [diagramsId] } } : {}),
        ...(topLevel || parent.spawnDepth !== undefined ? { spawnDepth: spawnDepth(parent) + 1 } : {}),
        ...(!topLevel && store.loadSession(parent.id, config.writeDir)?.archived ? { archived: true } : {}),
      }, config.writeDir)
      const task = provenance.agentPrompt(agent.task, topLevel ? 'Independent agent task' : 'Task from parent agent')
      const promptProvenance = scope ? provenance.assemble([
        ...task.sections,
        ...scope.map(part => ({ ...part, epicTicket: true, text: `\n\n${part.text}` })),
      ], { ...task, triggerText: agent.task, promptAutomationsParsed: true }) : task
      request.input = { prompt: promptProvenance.text, promptProvenance, images }
    } catch (err) {
      child.error = err.message || String(err)
    }
    writeJson(file, state)
  }

  const launch = (current, turns) => {
    const members = topLevel ? current.topLevelSpawns : current.children
    const caller = store.loadSession(parent.id, config.writeDir)
    for (const [index, request] of prepared.entries()) {
      const { key, target, session, input } = request
      const child = members[key]
      if (child.runId || child.error || child.cancelRequestedAt) continue
      try {
        assertSpawnDepth(caller)
        if (turns) {
          if (turns[index].status === 'rejected') throw turns[index].reason
          if (request.remote) {
            const next = resolveChild(caller, current, request.args, epicRoot(caller), { expected: target.entry })
            request.remote.issue({ parent: caller, context: { ...context, save: () => writeJson(file, current) },
              child, agent: request.args, target: { ...next.target, input: turns[index].value } })
            continue
          }
          assertPreparedChild(caller, current, request, child, batchId, turns[index].value, topLevel)
        }
        require('./Harness').spawnRun(session.id, target.mode === 'plan' ? 'plan' : 'run', {
          mode: target.mode, autoName: true, ...(turns ? turns[index].value : input),
          ...(root && !topLevel ? { epicLaunchToken: require('./epicWorker').launchToken } : {}),
          onPrepared: run => {
            child.runId = run.id
            writeJson(file, current)
          },
        })
      } catch (err) {
        // Preserve failed members and launch the rest in original request order.
        child.error = err?.message || String(err) || 'Child launch failed'
        writeJson(file, current)
      }
    }
    return response(members)
  }

  if (!prepared.some(request => request.remote || request.input && request.target.entry.kind === 'plugin')) return launch(state)
  const owner = { id: crypto.randomUUID(), pid: process.pid, identity: locks.identity() }
  batches[batchId].preparing = owner
  writeJson(file, state)
  // Start callbacks after the synchronous record lock releases. Reacquire it
  // only for the commit, using fresh membership, permissions and cancellation.
  const pending = Promise.resolve().then(() => Promise.allSettled(prepared.map(async ({ session, target, input, remote, args }) => {
    if (remote) return remote.prepare({ parent, agent: args, target })
    return input && target.entry.kind === 'plugin' ? require('./Harness').prepareChildTurn(session, target.entry, input) : input
  }))).then(turns => withLock(context.sessionId, context.runId, () => {
    const current = readJson(file)
    const batch = (topLevel ? current?.topLevelBatches : current?.spawnBatches)?.[batchId]
    if (batch?.preparing?.id !== owner.id) fail('Spawn reservation changed during preparation')
    delete batch.preparing
    try {
      stateFor(context)
      if (current.cancelledAt) fail('Parent cancelled this batch')
      return launch(current, turns)
    } catch (err) {
      for (const key of keys) {
        const child = (topLevel ? current.topLevelSpawns : current.children)[key]
        if (!child.runId && !child.error && !child.cancelRequestedAt) child.error = err.message
      }
      throw err
    } finally {
      writeJson(file, current)
    }
  })).finally(() => preparations.delete(owner.id))
  preparations.set(owner.id, pending)
  return pending
})

const statesFor = (sessionId) => listNames(path.join(paths.sessionDir(sessionId, config.writeDir), 'delegation'))
  .filter(name => name.endsWith('.json'))
  .map(name => ({ runId: name.slice(0, -5), state: readJson(fileFor(sessionId, name.slice(0, -5))) }))
  .filter(item => item.state)

const ownedChild = (context, args) => {
  stateFor(context)
  const child = statesFor(context.sessionId).flatMap(({ state }) => Object.values(state.children || {}))
    .find(item => item.sessionId === args.sessionId && item.runId === args.runId)
  if (!child || !child.sessionId || !child.runId) fail('Child does not belong to this parent session')
  return child
}
const childStatus = (child, refresh = false) => {
  const result = describe(child)
  if (result.remote) return load('controls')?.describe(child, result, refresh) || result
  return result
}
const status = (context, args) => childStatus(ownedChild(context, args), true)
const cancelChild = (sessionId) => {
  const session = store.loadSession(sessionId, config.writeDir)
  if (!isDelegatedChild(session)) return
  withLock(session.parentSessionId, session.parentRunId, (file) => {
    if (!isDelegatedChild(store.loadSession(sessionId, config.writeDir))) return
    const state = readJson(file)
    if (!state) return
    for (const child of Object.values(state.children || {})) {
      if (child.sessionId === sessionId && !child.result && !describe(child).done) child.cancelRequestedAt = Date.now()
    }
    writeJson(file, state)
  })
}
const stop = (context, args) => {
  const child = ownedChild(context, args)
  const result = describe(child)
  if (result.remote && load('controls')?.stop(child)) return childStatus(child)
  if (!result.done || childHasWork(child, { includeSilent: true })) {
    cancelChild(child.sessionId)
    require('./Harness').stop(child.sessionId, { delegated: true })
  }
  return childStatus(ownedChild(context, args))
}
// Waiting is a snapshot: automatic delivery resumes the parent when results arrive.
const wait = async (context, args) => {
  if (args.seconds !== undefined && (!Number.isFinite(args.seconds) || args.seconds < 0 || args.seconds > 20)) fail('seconds must be between 0 and 20')
  return childStatus(ownedChild(context, args))
}

const closeState = (state) => {
  if (state.credentialHash) fs.rmSync(credentialFile(state.credentialHash), { force: true })
  if (state.workspaceCredentialHash) fs.rmSync(credentialFile(state.workspaceCredentialHash), { force: true })
  if (state.diagramsCredentialHash) fs.rmSync(credentialFile(state.diagramsCredentialHash), { force: true })
  if (state.visionCredentialHash) fs.rmSync(credentialFile(state.visionCredentialHash), { force: true })
  state.closed = true
  state.closedAt ||= Date.now()
}
const closeRun = (sessionId, runId) => {
  const previous = readJson(fileFor(sessionId, runId))
  if (!previous || previous.closed) return
  withLock(sessionId, runId, (file) => {
    const state = readJson(file)
    if (!state || state.closed) return
    trackRun(sessionId, runId)
    closeState(state)
    writeJson(file, state)
  })
}
const parentAllowed = (sessionId, runId) => {
  const parent = store.loadSession(sessionId, config.writeDir)
  const run = store.loadRun(sessionId, runId, config.writeDir)
  if (run?.workflow) return canDelegate(parent) && workflowAllowed(sessionId, runId)
  const state = readJson(fileFor(sessionId, runId))
  return Boolean(canDelegate(parent) && state && !state.cancelledAt && run)
}

const childHasWork = (child, options) => Boolean(child.sessionId && !store.loadSession(child.sessionId, config.writeDir)?.delegationDetached && (
  store.listRuns(child.sessionId, config.writeDir).some(run => !run.endedAt) || hasPendingChildren(child.sessionId, options)))

const workflowChildren = (sessionId) => {
  const sessionIndex = require('../store/sessionIndex')
  // Durable controller references cover an index write missed under contention.
  const indexedIds = typeof sessionIndex.workflowChildIds === 'function'
    ? sessionIndex.workflowChildIds(sessionId)
    : sessionIndex.query({ workspaceId: store.loadSession(sessionId, config.writeDir)?.workspaceId, includeArchived: true })
      .filter(session => session.parentSessionId === sessionId && session.childKind === 'workflow')
      .map(session => session.id)
  const ids = new Set([
    ...store.listRuns(sessionId, config.writeDir).flatMap(run => run.workflowChildren || []),
    ...indexedIds,
  ])
  return [...ids].map(id => store.loadSession(id, config.writeDir))
    .filter(session => session?.parentSessionId === sessionId && session.childKind === 'workflow')
}

const workflowChildrenAsync = async (sessionId) => {
  const sessionIndex = require('../store/sessionIndex')
  const [runs, indexedIds] = await Promise.all([
    store.listRunsAsync(sessionId, config.writeDir),
    typeof sessionIndex.workflowChildIds === 'function'
      ? sessionIndex.workflowChildIds(sessionId)
      : store.loadSessionAsync(sessionId, config.writeDir).then(parent =>
        sessionIndex.query({ workspaceId: parent?.workspaceId, includeArchived: true })
          .filter(session => session.parentSessionId === sessionId && session.childKind === 'workflow')
          .map(session => session.id)),
  ])
  const ids = new Set([
    ...runs.flatMap(run => run.workflowChildren || []),
    ...indexedIds,
  ])
  const loaded = await Promise.all([...ids].map(id => store.loadSessionAsync(id, config.writeDir)))
  return loaded.filter(session => session?.parentSessionId === sessionId && session.childKind === 'workflow')
}

const stopChildren = (sessionId, runId) => {
  const workflowSessions = workflowChildren(sessionId).filter(session => session.parentRunId === runId)
  if (!fs.existsSync(fileFor(sessionId, runId)) && !workflowSessions.length &&
    !store.loadRun(sessionId, runId, config.writeDir)?.workflow) return
  // The scheduler uses this same lock, so stop cannot race a new delivery batch.
  withLock(sessionId, 'delivery', () => {
    const remoteStops = []
    const sessions = new Set(workflowSessions.filter(session =>
      !store.listRuns(session.id, config.writeDir).at(-1)?.endedAt ||
      ['running', 'awaiting_input'].includes(session.status) || hasPendingChildren(session.id))
      .map(session => session.id))
    withLock(sessionId, runId, (file) => {
      const state = readJson(file) || { sessionId, runId, children: {} }
      trackRun(sessionId, runId)
      closeState(state)
      state.cancelledAt ||= Date.now()
      for (const child of Object.values(state.children || {})) {
        child.delivery = { ...child.delivery, status: 'suppressed', suppressedAt: Date.now() }
        const result = describe(child)
        if (result.remote && load('controls')) {
          remoteStops.push(child)
          continue
        }
        if (!result.done || childHasWork(child, { includeSilent: true })) {
          child.cancelRequestedAt ||= Date.now()
          if (child.sessionId) sessions.add(child.sessionId)
        }
      }
      writeJson(file, state)
    })
    // Release the record lock before stop calls back into cancelChild.
    for (const childSessionId of sessions) require('./Harness').stop(childSessionId, { delegated: true })
    if (remoteStops.length) load('controls')?.stopAll(remoteStops)
  })
}

const suppressesReturn = child => child.returnMode === 'silent' || (child.returnMode !== 'completion' && child.dontReturn === true)
const retryableDelivery = (child) => {
  if (suppressesReturn(child)) return false
  if (child.delivery?.status !== 'delivered' || !child.delivery.runId) return false
  const run = store.loadRun(child.parentSessionId, child.delivery.runId, config.writeDir)
  if (!run?.delegationDelivery || run.pid || run.providerRunId ||
    !['running', 'interrupted', 'disconnected'].includes(run.status)) return false
  // A later manual turn supersedes an old launch retry, matching delivery's
  // latest-turn rule. This history read is only for the rare unstarted receipt.
  return store.listRuns(child.parentSessionId, config.writeDir).at(-1)?.id === run.id
}
const childPending = (child, options) => !['delivered', 'suppressed'].includes(child.delivery?.status) ||
  retryableDelivery(child) || childHasWork(child, options) || !describe(child).done
const settled = (state) => state?.closed && Object.values(state.children || {}).every(child => !childPending(child))
const maintenanceLock = (sessionId, runId, fn) => withLock(sessionId, runId, file => {
  // Both recovery and delivery repair missing run IDs. Defer that repair while
  // a live caller is still preparing any attached members of this record.
  const state = runId === 'delivery' ? null : readJson(file)
  if (!state?.closed && Object.values(state?.spawnBatches || {}).some(preparing) && parentActive(sessionId, runId)) {
    throw Object.assign(new Error('Child prompts are being prepared'), { status: 409 })
  }
  return fn(file, state)
}, { nonblock: true })
let seeded = false
let seedSessions = null
let seedSessionAt = 0
let seedRunNames = null
let seedRunAt = 0
const recordNamesFor = (sessionId) => listNames(path.join(paths.sessionDir(sessionId, config.writeDir), 'delegation'))
  .filter(name => name.endsWith('.json'))
const seedRecord = (sessionId, runId) => {
  try {
    maintenanceLock(sessionId, runId, (_file, state) => {
      if (state && !settled(state)) trackRun(sessionId, runId)
    })
  } catch (err) {
    if (err.status !== 409) throw err
    // The live writer owns its record; keeping a marker is safe and idempotent.
    trackRun(sessionId, runId)
  }
}
const seedPending = async (checkpoint) => {
  if (seeded) return
  // Backfill history in bounded slices after current work, including archives.
  seedSessions ||= require('../store/sessionIndex').query({ includeArchived: true })
  const discovered = new Set()
  for (let count = 0; count < 32 && seedSessionAt < seedSessions.length; count += 1) {
    const sessionId = seedSessions[seedSessionAt].id
    seedRunNames ||= recordNamesFor(sessionId)
    if (seedRunAt < seedRunNames.length) {
      seedRecord(sessionId, seedRunNames[seedRunAt].slice(0, -5))
      seedRunAt += 1
      discovered.add(sessionId)
    }
    if (seedRunAt >= seedRunNames.length) {
      seedSessionAt += 1
      seedRunNames = null
      seedRunAt = 0
    }
    await checkpoint()
  }
  if (seedSessionAt >= seedSessions.length) {
    seeded = true
    seedSessions = null
  }
  for (const sessionId of discovered) {
    recoverPendingParent(sessionId)
    await checkpoint()
  }
}
const recoverIdleOwner = (session) => {
  const owner = readJson(paths.daemonPid(session.id, config.writeDir))
  if (locks.ownerAlive(owner)) return
  let lock
  try {
    lock = locks.acquire(session.id, config.writeDir)
    store.recoverSession(session.id, config.writeDir)
  } catch (err) { if (err.status !== 409) throw err }
  finally { lock?.release() }
}
const recoverChild = (child, state) => {
  if (!child.sessionId || !child.runId) return
  const session = store.loadSession(child.sessionId, config.writeDir)
  if (!session || session.delegationDetached) return
  if (session.remote && load('spawn')?.recover(session, child)) return
  if ((state.cancelledAt || child.cancelRequestedAt) && !session.stopRequestedAt) require('./Harness').stop(session.id, { delegated: true })
  const runs = store.listRuns(child.sessionId, config.writeDir)
  if (!runs.some(run => !run.endedAt)) return
  const stopAt = session.stopRequestedAt || child.cancelRequestedAt || state.cancelledAt
  if (stopAt && Date.now() - stopAt > 10000) {
    withDeliveryLock(session.id, () => {
      if (store.loadSession(session.id, config.writeDir)?.delegationDetached) return
      const owner = readJson(paths.daemonPid(session.id, config.writeDir))
      if (locks.ownerAlive(owner)) require('./process').signal(-owner.pid, 'SIGKILL')
    })
  }
  recoverIdleOwner(session)
}
const settleSubagentParent = (sessionId) => {
  if (store.loadSession(sessionId, config.writeDir)?.status !== 'subagent') return true
  if (hasPendingChildren(sessionId) || locks.holds(sessionId, config.writeDir)) return false
  let lock
  try {
    lock = locks.acquire(sessionId, config.writeDir)
    if (store.loadSession(sessionId, config.writeDir)?.status === 'subagent') {
      if (hasPendingChildren(sessionId)) return false
      store.updateSession(sessionId, { status: 'idle' }, config.writeDir)
    }
    return true
  } catch (err) { if (err.status !== 409) throw err }
  finally { lock?.release() }
  return false
}

const recoverPendingParent = (sessionId) => {
  try {
    const session = store.loadSession(sessionId, config.writeDir)
    if (!session) return
    if (['running', 'awaiting_input'].includes(session.status)) recoverIdleOwner(session)
    for (const { runId, state } of pendingStatesFor(sessionId)) {
      if (!state) continue
      maintenanceLock(sessionId, runId, (file, current) => {
        if (!current) return
        let changed = false
        if (!current.closed && store.loadRun(sessionId, runId, config.writeDir)?.endedAt) {
          closeState(current)
          changed = true
        }
        // Suppressed spawns need the same interrupted-launch repair as returns.
        // maintenanceLock excludes reservations held by live prompt builders.
        for (const child of Object.values(current.children || {})) {
          if (child.childKind !== 'workflow' && !child.runId && !child.error && !child.cancelRequestedAt) {
            child.error = 'Spawn was interrupted before launch; retry with a new key.'
            changed = true
          }
        }
        if (changed) writeJson(file, current)
      })
      for (const child of Object.values(state.children || {})) recoverChild(child, state)
    }
    require('./delegationDelivery').recoverParent(sessionId, {
      withLock: maintenanceLock, statesFor: pendingStatesFor, describe, retryableDelivery,
    })
    // Keep durable retry work when parent settlement loses the session lock.
    if (!settleSubagentParent(sessionId)) return
    for (const { runId } of pendingStatesFor(sessionId)) maintenanceLock(sessionId, runId, (_file, state) => {
      if (!state || settled(state)) fs.rmSync(pendingFile(sessionId, runId), { force: true })
    })
    try { fs.rmdirSync(path.join(pendingDir(), sessionId)) }
    catch (err) { if (!['ENOENT', 'ENOTEMPTY'].includes(err.code)) throw err }
  } catch (err) { if (err.status !== 409) throw err }
}

const recoveryTargets = new Map()
let recoverySweep = null
let recoveryWorker = null
const yieldRecovery = () => new Promise(resolve => setImmediate(resolve))
const recoverTarget = async (sessionId, checkpoint = yieldRecovery) => {
  recoverPendingParent(sessionId)
  // Completion events also repair discoverability for this particular parent.
  for (const name of recordNamesFor(sessionId)) {
    seedRecord(sessionId, name.slice(0, -5))
    await checkpoint()
  }
  recoverPendingParent(sessionId)
}
const drainRecoveryTargets = async () => {
  while (recoveryTargets.size) {
    const [sessionId, waiters] = recoveryTargets.entries().next().value
    // A request arriving during this attempt gets a fresh attempt afterward.
    recoveryTargets.delete(sessionId)
    try {
      await recoverTarget(sessionId)
      for (const waiter of waiters) waiter.resolve()
    } catch (err) {
      for (const waiter of waiters) waiter.reject(err)
    }
  }
}
const recoveryCheckpoint = async () => {
  await yieldRecovery()
  await drainRecoveryTargets()
}
const recoverSweep = async () => {
  // Current durable work must never wait for the historical backfill.
  for (const sessionId of listNames(pendingDir())) {
    recoverPendingParent(sessionId)
    await recoveryCheckpoint()
  }
  for (const session of require('../store/sessionIndex').query({ statuses: ['running', 'awaiting_input', 'subagent'], includeArchived: true })) {
    // Revisit subagent status on every sweep, even with no pending marker:
    // a daemon can finalize after cleanup, or an older worker lost the marker.
    if (session.status === 'subagent') await recoverTarget(session.id, recoveryCheckpoint)
    else recoverIdleOwner(session)
    await recoveryCheckpoint()
  }
  // Continue bounded historical slices without waiting for a later sweep.
  // Each checkpoint gives current completion events priority.
  while (!seeded) await seedPending(recoveryCheckpoint)
}
const drainRecovery = async () => {
  try {
    while (recoveryTargets.size || recoverySweep) {
      await drainRecoveryTargets()
      if (!recoverySweep) continue
      const waiters = recoverySweep
      recoverySweep = null
      try {
        await recoverSweep()
        for (const waiter of waiters) waiter.resolve()
      } catch (err) {
        for (const waiter of waiters) waiter.reject(err)
      }
    }
  } finally { recoveryWorker = null }
}
// Callers await their own recovery attempt, not an unrelated startup scan.
const recover = ({ sessionIds } = {}) => {
  const pending = sessionIds ? [...new Set(sessionIds)].map(sessionId => new Promise((resolve, reject) => {
    if (!recoveryTargets.has(sessionId)) recoveryTargets.set(sessionId, [])
    recoveryTargets.get(sessionId).push({ resolve, reject })
  })) : [new Promise((resolve, reject) => {
    recoverySweep ||= []
    recoverySweep.push({ resolve, reject })
  })]
  recoveryWorker ||= Promise.resolve().then(drainRecovery)
  return Promise.all(pending)
}

// Cancellation must reach silent descendants even after their parent returned.
const hasPendingChildren = (sessionId, options = {}) =>
  require('../store/queuedMessageStore').hasPendingMcp(sessionId, config.writeDir) ||
  statesFor(sessionId).some(({ state }) =>
  Object.values(state.children || {}).some(child => child.childKind !== 'workflow' &&
    (options.includeSilent || !suppressesReturn(child)) && childPending(child, options)))

const workflowDescription = (session, run, pendingQuestions) => {
  const description = describeRecords({
    sessionId: session.id, runId: run?.id, childKind: 'workflow',
    ...(session.stopRequestedAt ? { cancelRequestedAt: session.stopRequestedAt } : {}),
  }, session, run, pendingQuestions)
  return !session.stopRequestedAt && hasPendingChildren(session.id)
    ? { ...description, done: false, state: 'running', finalResponse: undefined } : description
}

const childrenFor = (sessionId) => [
  ...statesFor(sessionId).flatMap(({ runId, state }) =>
    Object.values(state.children || {}).map(child => ({ ...describe(child), parentRunId: runId }))),
  ...workflowChildren(sessionId).map(session => workflowDescription(session,
    store.listRuns(session.id, config.writeDir).at(-1), questions.listQuestions(session.id, config.writeDir))),
]
const childrenForAsync = async (sessionId, { readQuestions = loadQuestionsAsync } = {}) => {
  const names = await listNamesAsync(path.join(paths.sessionDir(sessionId, config.writeDir), 'delegation'))
  const children = await Promise.all(names.filter(name => name.endsWith('.json')).map(async name => {
    const runId = name.slice(0, -5)
    const state = await readJsonAsync(fileFor(sessionId, runId))
    return Promise.all(Object.values(state?.children || {}).map(async child => ({ ...await describeAsync(child, readQuestions), parentRunId: runId })))
  }))
  await require('../store/sessionIndex').whenReady()
  const workflowSessions = await workflowChildrenAsync(sessionId)
  const workflows = await Promise.all(workflowSessions.map(async session => {
    const [runs, pendingQuestions] = await Promise.all([
      store.listRunsAsync(session.id, config.writeDir), readQuestions(session.id),
    ])
    return workflowDescription(session, runs.at(-1), pendingQuestions)
  }))
  return [...children.flat(), ...workflows]
}

const assertChildRun = (session, mode, { userFollowup = false, baseMode = mode } = {}) => {
  internalReadOnly.assertMode(session, mode)
  if ((session?.epicJob && mode !== 'agent') || (userFollowup && isEpicTicket(session) && store.listRuns(session.id, config.writeDir).length)) {
    fail('Epic tickets only accept automatic child results and MCP continuations. Resolve or resume the epic execution instead.')
  }
  if (!session?.parentRunId || session.delegationDetached) return
  if (userFollowup && session.childKind !== 'workflow' && store.listRuns(session.id, config.writeDir).length) return
  if (session.stopRequestedAt || session.status === 'stopped') fail('This child was stopped; it cannot start another run')
  if (!parentAllowed(session.parentSessionId, session.parentRunId)) fail('The parent cancelled this child; it cannot start another run')
  const floor = session.childKind === 'workflow' ? session.delegationMode || session.mode : session.delegationMode
  if (!Object.hasOwn(modeRank, baseMode) || !Object.hasOwn(modeRank, floor) ||
    modeRank[baseMode] < modeRank[floor]) fail('Child permissions cannot be broadened')
}

const guidance = (provider, child = false, { session, canDelegate: enabled, model, mode, messageType, delegationTools, exploration, explorationOnly } = {}) => {
  const maxDepth = getUiSettings(config.writeDir).maxSubagentDepth
  const allowed = enabled ?? (session ? canSpawn(session) : !child && maxDepth > 0)
  const prompts = require('../prompts')
  const context = { model: model || require('../prompt/context').sessionModel(session), mode: mode ?? session?.mode, messageType, child, canDelegate: allowed, delegationTools }
  if (!allowed) return explorationOnly ? '' : prompts.text('delegationChild', provider, context)
  const id = !child && context.mode === 'leader' ? 'delegationLeader' : prompts.selectVersion('delegationParent', context)
  const template = prompts.text(id, provider, context)
  if (!template.trim()) return ''
  const target = exploration ?? explorationTarget()
  const vars = { explorationModel: target.model ?? 'default (omit the model argument)', explorationProvider: target.provider }
  const selection = `For exploration and fact-finding, use model ${vars.explorationModel} with provider ${target.provider}. This replaces earlier exploration defaults. If unavailable or restricted, use inherit.`
  if (explorationOnly) return selection
  const needsSelection = !template.includes('{{explorationModel}}') || !template.includes('{{explorationProvider}}')
  const scope = child && id === 'delegationParent' ? 'Stay within your assigned task. Return findings to your parent after any child work finishes, then stop.' : ''
  return [scope, prompts.render(id, vars, provider, context), needsSelection && selection].filter(Boolean).join('\n\n')
}

const withDeliveryLock = (sessionId, fn, options) => withLock(sessionId, 'delivery', fn, options)

// Peer events and normal delivery must serialize writes to the same batch.
const withChildRecord = (session, update) => withLock(session.parentSessionId, session.parentRunId, file => {
  const state = readJson(file)
  const child = Object.values(state?.children || {}).find(item => item.sessionId === session.id)
  if (!child) return false
  return update(child, () => writeJson(file, state))
}, { nonblock: true })

module.exports = { withDeliveryLock, withChildRecord, childrenFor, childrenForAsync, hasPendingChildren, assertChildRun, isEpicTicket, canDelegate, canSpawn, canSelectWorkspace, eligibleWorkspace, providerRestriction, preparedSession, open, authenticate, credentialFiles, openWorkspace, authenticateWorkspace, revokeWorkspace, openVision, authenticateVision, revokeVision, diagrams, workspaceList, imageList, recordVisionImage, spawn, status, wait, stop, stopChildren, closeRun, cancelChild, recover, parentActive, parentAllowed, workflowAllowed, guidance, describe }
