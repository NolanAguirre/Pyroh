const config = require('../config')
const crypto = require('crypto')
const { createRequestMetrics, summarizeRequestMetrics } = require('../agents/requestMetrics')
const { createDriver, MEMORY_SERVER_NAME } = require('../agents/driver')
const { AGENT_MODES } = require('../agents/modes')
const registry = require('../registry')
const workspaceStore = require('../store/workspaceStore')
const paths = require('../store/paths')
const sessionStore = require('../store/sessionStore')
const { explorationTarget } = require('../store/modelSettings')
const { rewritePromptWithProvenance } = require('../prompt/rewrite')
const provenance = require('../prompt/provenance')
const { diagramHistory, messageText, mentionsDiagram } = require('../prompt/diagramTranscript')
const prompts = require('../prompts')
const { promptIds, appliedPromptIds, kanbanReferenceNumbers, appliedKanbanReferences } = require('../prompt/inclusions')
const { sessionModel } = require('../prompt/context')
const { actionsForPrompt, prependNotesWithProvenance } = require('../prompt/actions')
const { detectTriggers, triggerConditionExclusion } = require('../prompt/conditions')
const { publishPrompt } = require('./promptPublisher')
const mcpRegistry = require('../registry/mcp')
const mcpSelection = require('./mcpSelection')
const directMemory = require('./directMemory')
const workspaceAccess = require('./workspaceAccess')
const { discoverHarnessTools } = require('./mcpDiscovery')
const internalReadOnly = require('./internalReadOnly')
const { createCompaction, due, toolBoundary } = require('./compaction')

const addUsage = (total, usage) => {
  if (!usage) return total
  if (!total) return { ...usage }
  const sum = { ...total }
  for (const [key, value] of Object.entries(usage)) {
    if (typeof value === 'number') sum[key] = (typeof sum[key] === 'number' ? sum[key] : 0) + value
  }
  return sum
}

// A source session on a fork or a moved chat must never bypass the direct gate.
const memoryServer = (session, logicalMode) => {
  if (!config.memoryMcpUrl) throw new Error('create_memory needs HARNESS_MEMORY_MCP_URL (the mcp-memory service)')
  if (logicalMode !== 'memory-extract') return { name: MEMORY_SERVER_NAME, url: directMemory.url(session) }
  if (!session.sourceSessionId) throw new Error('create_memory needs a session with a sourceSessionId')
  const route = [session.sourceSessionId, session.id].map(encodeURIComponent).join('/')
  return { name: MEMORY_SERVER_NAME, url: `${config.memoryMcpUrl}/mcp/${route}` }
}

// Harness tools for the driver: `list` holds the allowed ids, and each tool's
// callback is only present when it is allowed. Providers deliver them their own way.
// `mcpServers` ({ name, url }) holds MCP tools resolved from current registrations
// and live run credentials. Retained selection never grants tool permission.
const driverTools = ({ askUser, harnessTools, session, logicalMode, extraMcpServers = [], selectedMcpIds = [] }) => {
  const list = Array.isArray(harnessTools) ? harnessTools : typeof askUser === 'function' ? ['ask_user'] : []
  const tools = { list }
  const mcpServers = [...extraMcpServers]
  if (list.includes('ask_user') && typeof askUser === 'function') tools.askUser = askUser
  if (list.includes('create_memory') && selectedMcpIds.includes('harness:memory')) mcpServers.push(memoryServer(session, logicalMode))
  if (mcpServers.length) tools.mcpServers = mcpServers
  return tools
}

// One agent turn: create (or resume) a driver, send a prompt, stream events,
// wait for the result, then close. Callers persist runs, plans, and session
// status around this helper.
//
// steering: { watch(onSteer) => stop, take() => steers, onSteer? }. A steer
// cancels the in-flight send; the steer text is then sent on the same
// conversation, and the turn result covers every segment.
//
// harnessTools: registry tool ids allowed this turn. Omitted means every
// harness tool with a callback here (ask_user when askUser is given).
const runOneTurn = async ({
  session,
  runId,
  writeDir,
  action,
  mode,
  plugin,
  prompt,
  images,
  promptProvenance,
  model,
  tools,
  outputSchema,
  signal,
  onEvent,
  askUser,
  harnessTools,
  onCreated,
  onInflight,
  onPromptRewrite,
  steering,
  epicReview,
  epicIndex,
  fresh = false,
  terse,
  instructions,
  delegationEligible,
}) => {
  const summarizer = ['session-summarizer', 'harness-briefing'].includes(session.internalRole)
  const briefingPrune = session.internalRole === internalReadOnly.ROLE
  const internalConversation = summarizer || briefingPrune
  const readOnly = internalReadOnly.isReadOnly(session)
  if (internalConversation) {
    require('./internalAgentDelivery').assertThread(session)
    const delivery = runId && sessionStore.loadRun(session.id, runId, writeDir)?.internalDelivery
    if (delivery && delivery.status !== 'prepared') {
      throw new Error('This internal run already attempted delivery. Settle its saved receipt before issuing another request; replay is blocked.')
    }
  }
  const kanbanAssistant = session.internalRole === 'kanban-assistant'
  const aiArchive = session.internalRole === 'ai-archive'
  const promptFree = summarizer || kanbanAssistant || aiArchive || session.internalRole === 'speech-rewrite'
  const isolatedPrompt = promptFree || readOnly
  if ((promptFree || readOnly) && fresh) {
    throw new Error('Internal agent calls require their managed persistent conversation')
  }
  if (kanbanAssistant && (session.workspaceId !== workspaceStore.KANBAN_WORKSPACE_ID || !session.kanbanTarget?.boardId)) {
    throw new Error('Kanban assistant target is missing')
  }
  if (promptFree) {
    tools = []
    harnessTools = []
    delegationEligible = false
  }
  if (readOnly) {
    if (briefingPrune && session.workspaceId !== workspaceStore.SYSTEM_WORKSPACE_ID) throw new Error('Digest requires its internal system session')
    if (Array.isArray(tools) && tools.length === 0) throw new Error('Digest requires source read tools')
    harnessTools = []
  }
  const workspace = registry.sessionWorkspace(session)
  const entry = registry.turnMode(mode ?? session.mode, plugin, workspace)
  const logicalMode = entry?.id ?? mode ?? session.mode ?? 'agent'
  if (aiArchive && (session.workspaceId !== workspaceStore.SYSTEM_WORKSPACE_ID || session.providerAgentId ||
      logicalMode !== 'ask' || !['cursor', 'claude'].includes(session.provider))) {
    throw new Error('AI archive requires a new system session in ask mode with Cursor or Claude')
  }
  const previousLogicalMode = session.providerConfiguration?.settings.logicalMode
  const leavingLeader = logicalMode !== 'leader' && (previousLogicalMode?.id ?? previousLogicalMode) === 'leader'
  let messageType = promptProvenance?.messageType ?? 'user'
  mode = entry?.base || mode || session.mode
  internalReadOnly.assertMode(session, mode)
  const primitive = AGENT_MODES.includes(mode)
  // The daemon holds the session lease for the entire handoff. Do this before
  // calculating first-message injections, opening MCP or resuming the old SDK.
  const compaction = createCompaction({ session, runId, writeDir, signal, onEvent })
  const run = runId && sessionStore.loadRun(session.id, runId, writeDir)
  const manual = run?.handoff?.kind === 'compaction' ? run.handoff : null
  if (manual) registry.assertBundledPluginEnabled(workspace, 'new-chat')
  const canCompact = !internalConversation && !aiArchive && !fresh && session.childKind !== 'compaction'
  const unseeded = session.compaction && session.compaction.delivery !== 'accepted'
  let rotate = false
  if (canCompact && (manual || due(session, model) || unseeded)) {
    try {
      rotate = await compaction.prepare({ manual, model })
    } catch (error) {
      if (!signal?.aborted) throw error
    }
  }
  if (signal?.aborted) return { result: { status: 'cancelled' }, providerAgentId: session.providerAgentId }
  fresh ||= Boolean(rotate)
  // Native fork restrictions follow the logical session. The provider's
  // original fork ID and cache comparison apply only to its first thread.
  const inheritedConfiguration = session.fork?.kind === 'native' ? session.fork.sourceConfiguration : null
  let nativeFork = session.fork?.kind === 'native' && !session.compaction && !rotate
  if (nativeFork && (fresh || session.fork.state !== 'ready' || !session.providerAgentId || session.providerAgentId === session.fork.sourceProviderAgentId || session.provider !== session.fork.sourceConfiguration?.provider)) {
    throw new Error('Native forks require their saved child provider thread; fresh creation and transcript replay are unavailable')
  }
  // A moved chat starts a new provider conversation on another model, so it
  // gets that model's own first-message setup ahead of the copied transcript.
  const transferred = session.fork?.kind === 'transfer'
  const first = rotate || compaction.hasSeed() || ((!session.fork || transferred) && (!session.providerAgentId || fresh))
  terse = terse === undefined ? Boolean(entry?.terse) : terse
  if (instructions === undefined) instructions = inheritedConfiguration?.settings.mode === mode
    ? inheritedConfiguration.instructions ?? entry?.instructions : entry?.instructions
  if (outputSchema === undefined && inheritedConfiguration?.settings.mode === mode) {
    outputSchema = inheritedConfiguration.outputSchema
  }
  const child = Boolean(session.parentRunId) && session.childKind !== 'workflow' && !session.delegationDetached
  const managed = !promptFree && (primitive || child)
  const depth = session.depth ?? sessionStore.loadSession(session.id, writeDir)?.depth ?? 0
  const delegation = require('./delegation')
  const delegationSession = { ...session, depth }
  const eligible = primitive && run?.delegationEligible !== false && (delegationEligible ?? entry?.delegationEligible ?? true)
  const canDelegate = eligible && delegation.canSpawn(delegationSession)
  const canManageChildren = eligible && delegation.canDelegate(delegationSession) && delegation.hasPendingChildren(session.id)
  if (tools === undefined && inheritedConfiguration?.settings.tools !== undefined) tools = inheritedConfiguration.settings.tools
  const settings = { model: model || sessionModel(session) || inheritedConfiguration?.settings.model, cwd: workspaceStore.resolveSessionCwd(session, writeDir), mode, logicalMode, tools,
    ...((promptFree || internalConversation) && session.providerAgentId && !fresh ? { requireExisting: true } : {}),
    ...(inheritedConfiguration ? { reasoningEffort: inheritedConfiguration.settings.reasoningEffort } : {}),
    ...(nativeFork ? { requireExisting: true } : {}) }
  // Each daemon owns one session. Set its cwd before loading SDKs so shell
  // initialization and provider subprocesses inherit the workspace directory.
  process.chdir(settings.cwd)
  process.env.PWD = process.cwd()

  const sdkStoreDir = session.provider === 'cursor'
    ? await require('../store/cursorStore').prepare(session, writeDir, { fresh })
    : undefined
  const textOnly = !kanbanAssistant && Array.isArray(tools) && tools.length === 0
  // Each trigger declares whether it applies only to the first prompt or every message.
  const includedPromptIds = new Set(appliedPromptIds(session, writeDir, { fresh }))
  const includedKanbanReferences = new Set(appliedKanbanReferences(session, writeDir, { fresh }))
  if (first && compaction.hasSeed()) {
    includedPromptIds.clear()
    includedKanbanReferences.clear()
  }
  const triggerText = promptProvenance?.triggerText ?? promptProvenance?.originalText ?? prompt
  const diagramInput = messageText(promptProvenance, prompt)
  const scanDiagrams = !isolatedPrompt && !textOnly && !session.epicBlockerCouncil && !session.internalRole
    && Boolean(session.workspaceId && config.harnessMcpUrl)
  let diagramTranscript = scanDiagrams
    ? mentionsDiagram(diagramInput) ? { matched: true } : await diagramHistory(session, writeDir)
    : null
  const diagramContext = { diagramInput: scanDiagrams ? diagramInput : '', diagramHistory: Boolean(diagramTranscript?.matched) }
  // Retries may carry an already assembled prompt. Keep unsent instructions,
  // but remove once-only inserts that the conversation already received.
  const automation = require('../store/promptAutomations').prepare(session.id,
    provenance.supplied(prompt, { ...promptProvenance, messageType }), writeDir)
  const allowedTools = inheritedConfiguration?.tools.list && Array.isArray(harnessTools)
    ? inheritedConfiguration.tools.list.filter(id => harnessTools.includes(id)) : harnessTools
  const memoryAllowed = Boolean(allowedTools?.includes('create_memory') && !session.epicBlockerCouncil && !session.epicJob)
  const memoryInput = memoryAllowed && !run?.handoff && !run?.delegationDelivery ? directMemory.requestText(automation.prompt) : ''
  const triggerContext = { ...diagramContext, first, provider: session.provider, model: settings.model, mode: logicalMode,
    cwd: settings.cwd, workspaceId: session.workspaceId, messageType, triggerText, memoryInput, memoryAllowed }
  const detectedTriggers = isolatedPrompt ? new Set() : detectTriggers(triggerText, triggerContext)
  // Only the assignment is Execute input. Preserve the board snapshot and
  // handoff format verbatim, outside trigger matching and plugin rewrites.
  const ticketContext = automation.prompt.sections.filter(part => part.epicTicket)
  const sourcePrompt = ticketContext.length
    ? provenance.assemble(automation.prompt.sections.filter(part => !part.epicTicket), automation.prompt)
    : automation.prompt
  require('../store/promptAutomations').replayStart(sourcePrompt.promptAutomationId, session.id, runId, writeDir)
  if ((automation.stripped || sourcePrompt.promptAutomationId) && !sourcePrompt.text.trim() && !images?.length) {
    return { result: { status: 'completed', result: '', durationMs: 0 }, providerAgentId: session.providerAgentId }
  }
  promptProvenance = provenance.assemble(sourcePrompt.sections.filter(part => !part.promptId || (
    part.promptId !== 'diagrams' && part.promptId !== 'addMemory' &&
    !(includedPromptIds.has(part.promptId) && prompts.includeOnce(part.promptId, session.provider,
      { model: settings.model, mode: logicalMode }))
    && !(part.promptId === 'kanbanReferences' && includedKanbanReferences.has(part.referenceNumber)
      && prompts.includeOncePerReference(part.promptId, session.provider, { model: settings.model, mode: logicalMode }))
    && (isolatedPrompt || !triggerConditionExclusion(part.promptId, triggerText, triggerContext, detectedTriggers))
  )), { ...sourcePrompt, triggerText })
  prompt = promptProvenance.text
  const initialPromptIds = [...new Set([...includedPromptIds, ...promptIds(promptProvenance)])]
  const incomingText = run?.rewriteInput ?? prompt
  const fired = isolatedPrompt ? [] : actionsForPrompt(incomingText, { ...triggerContext, textOnly, appliedPromptIds: initialPromptIds,
    internalRole: session.internalRole, baseMode: mode })
  const previousTools = session.providerConfiguration?.tools
  const requestedMcp = run?.queuedMessage?.mcpIncludes || []
  if (!isolatedPrompt && !textOnly) mcpSelection.initialize(session, writeDir)
  const selectMcp = (text, context) => {
    if (session.epicBlockerCouncil) return { servers: [], ids: [], evaluation: [], rejected: [] }
    if (readOnly) {
      if (requestedMcp.length) throw new Error('Digest sessions cannot include additional MCP services')
      return { servers: [], ids: ['harness:agents'], evaluation: [], rejected: [] }
    }
    if (promptFree || textOnly) {
      if (requestedMcp.length) throw new Error('This turn does not permit registered MCP services')
      return { servers: [], ids: [], evaluation: [], rejected: [] }
    }
    const selection = mcpRegistry.forTurn(session, text, { provider: session.provider, cwd: settings.cwd,
      workspaceId: session.workspaceId, internalRole: session.internalRole, baseMode: mode, model: settings.model, mode: logicalMode, messageType,
      memoryAllowed, ...context }, requestedMcp)
    if (selection.rejected.length) throw new Error(`MCP continuation could not activate: ${selection.rejected.map(item => `${item.id}: ${item.reason}`).join(', ')}`)
    mcpSelection.retain(session, selection.ids, writeDir)
    return selection
  }
  let selectedMcp = selectMcp(incomingText, { ...diagramContext, first, terse, triggerText, memoryInput, appliedPromptIds: initialPromptIds })
  // Saved names track removals. Legacy recovery maps them to canonical IDs once,
  // but saved URLs are never used to activate a service.
  const managedMcpNames = new Set([...(previousTools?.mcpServers || []), ...(inheritedConfiguration?.tools.mcpServers || [])]
    .map(server => server.name).filter(name => ['harness_agents', 'harness_mcp', 'vision', 'diagrams', MEMORY_SERVER_NAME, 'mcpdevid'].includes(name) || name.startsWith('harness_mcp_')))
  for (const name of [...(previousTools?.removedMcpServers || []), ...(inheritedConfiguration?.tools.removedMcpServers || [])]) {
    if (['harness_agents', 'harness_mcp', 'vision', 'diagrams', MEMORY_SERVER_NAME, 'mcpdevid'].includes(name) || name.startsWith('harness_mcp_')) managedMcpNames.add(name)
  }
  let workspaceServer = null
  let visionServer = null
  let diagramsServer = null
  try {
    const agentServer = !textOnly && (kanbanAssistant || selectedMcp.ids.includes('harness:agents')) ? delegation.open(session, runId, mode, {
      delegationAllowed: eligible && delegation.canDelegate(delegationSession),
    }) : null
    const workspaceServers = selection => {
      if (!textOnly && selection.ids.includes('harness:operations')
        && workspaceAccess.availableFor({ ...session, baseMode: mode })) {
        workspaceServer ||= delegation.openWorkspace(session, runId, mode)
        return [workspaceServer]
      }
      if (workspaceServer) delegation.revokeWorkspace(session.id, runId)
      workspaceServer = null
      return []
    }
    const visionServers = selection => {
      if (!textOnly && selection.ids.includes('harness:vision')
        && require('./visionAccess').availableFor({ ...session, baseMode: mode })) {
        visionServer ||= delegation.openVision(session, runId, mode)
        return [visionServer]
      }
      if (visionServer) delegation.revokeVision(session.id, runId)
      visionServer = null
      return []
    }
    const diagramServers = selection => {
      if (!textOnly && selection.ids.includes('harness:diagrams')) {
        diagramsServer ||= delegation.diagrams.open(session, runId, mode)
        return [diagramsServer]
      }
      if (diagramsServer) delegation.diagrams.revoke(session.id, runId)
      diagramsServer = null
      return []
    }
    const extraMcpServers = [...selectedMcp.servers, ...(agentServer ? [agentServer] : []), ...workspaceServers(selectedMcp), ...visionServers(selectedMcp), ...diagramServers(selectedMcp)]
    if (managed && ['grok', 'google'].includes(session.provider)) onEvent?.({ type: 'status', status: 'Harness cannot fully block native spawning for this provider. Only Harness delegation is requested.' })
    const configuredTools = {
      ...(textOnly ? {} : driverTools({ askUser: readOnly ? undefined : askUser, harnessTools: allowedTools, session, logicalMode, extraMcpServers, selectedMcpIds: selectedMcp.ids })),
      disableNativeSpawning: promptFree || managed || Boolean(inheritedConfiguration?.tools.disableNativeSpawning),
      ...(run?.delegationEligible === false && { disableDelegation: true }),
      ...(promptFree ? { summaryOnly: true } : {}),
      ...(kanbanAssistant ? { kanbanOnly: true } : {}),
      ...(session.internalRole === 'harness-briefing' ? { briefingOnly: true } : {}),
      ...(readOnly ? { internalReadOnly: true } : {}),
      restrictedChild: readOnly || Boolean(session.epicBlockerCouncil) || (child && mode !== 'agent') || Boolean(inheritedConfiguration?.tools.restrictedChild),
    }
    const trackMcp = () => {
      configuredTools.mcpRegistry = true
      configuredTools.mcpServers ||= []
      const currentNames = new Set(configuredTools.mcpServers.map(server => server.name))
      configuredTools.removedMcpServers = [...managedMcpNames].filter(name => !currentNames.has(name))
      for (const name of currentNames) managedMcpNames.add(name)
    }
    trackMcp()
    let discoveredTools = await discoverHarnessTools(configuredTools.mcpServers)
    const configuration = require('./providerConfiguration').snapshot(session.provider, settings, configuredTools, { instructions, outputSchema }, discoveredTools)
    sessionStore.updateSession(session.id, { providerConfiguration: configuration, ...(diagramTranscript && { diagramTranscript }) }, writeDir)
    if (nativeFork) {
      const comparison = require('./providerConfiguration').compare(session.fork.configurationKnown ? inheritedConfiguration : null, configuration)
      const cacheConfiguration = { ...comparison, runId, updatedAt: Date.now() }
      sessionStore.updateSession(session.id, { cacheConfiguration }, writeDir)
      if (runId) sessionStore.updateRun(session.id, runId, { cacheConfiguration }, writeDir)
      onEvent?.({ type: 'cache_configuration', ...cacheConfiguration })
    }
    const makeDriver = () => createDriver({
      provider: session.provider,
      writeDir,
      sdkStoreDir,
      codex: session.codex,
      grok: session.grok,
      claude: session.claude,
      permissions: session.claudePermissions,
      requestEvidence: runId ? { sessionId: session.id, runId } : undefined,
      onPermissions: (claudePermissions) => sessionStore.updateSession(session.id, { claudePermissions }, writeDir),
      tools: configuredTools,
    })
    let driver = makeDriver()
    let usage = null
    let durationMs = null
    let requestMetrics = null
    let requestMetricsOpen = false
    const requestSegments = new Map()
    const publishRequestMetrics = (segmentResult, collector = requestMetrics) => {
      if (!collector) return null
      const metrics = { ...collector.snapshot(segmentResult), updatedAt: Date.now() }
      requestSegments.set(metrics.segmentId, metrics)
      if (segmentResult && collector === requestMetrics) requestMetricsOpen = false
      const modelRequests = { ...summarizeRequestMetrics([...requestSegments.values()]), updatedAt: metrics.updatedAt }
      onEvent?.({ type: 'model_request_metrics', metrics })
      if (runId) sessionStore.updateRun(session.id, runId, { modelRequests }, writeDir)
      return modelRequests
    }

    try {
      if (signal?.aborted) return { result: { status: 'cancelled' }, providerAgentId: session.providerAgentId }
      if (session.fork && fresh && !rotate) sessionStore.updateSession(session.id, { forkHistorySeed: null }, writeDir)
      if (session.providerAgentId && !fresh) {
        await driver.resume(session.providerAgentId, settings)
      } else {
        const sessionName = registry.builtinMode(session.mode, workspace)?.sessionName
        const named = session.provider === 'cursor' && sessionName ? { ...settings, name: sessionName } : settings
        await driver.create(named)
      }
      let providerAgentId = driver.providerAgentId()
      if (rotate) compaction.commit(providerAgentId)
      if (session.providerAgentId && providerAgentId !== session.providerAgentId) includedKanbanReferences.clear()
      if ((nativeFork || internalConversation && session.providerAgentId) && providerAgentId !== session.providerAgentId) throw new Error('Persistent conversation resume returned a different provider thread')
      if (internalConversation) {
        if (!providerAgentId) throw new Error('Internal conversation has no durable provider thread identity')
        sessionStore.updateSession(session.id, {
          providerAgentId, internalThread: { provider: session.provider, providerAgentId },
        }, writeDir)
      }
      configuration.settings = { ...configuration.settings, ...driver.resolvedSettings?.() }
      const promptContext = () => ({ diagramHistory: Boolean(diagramTranscript?.matched), delegationTools: discoveredTools.harness_agents, cwd: settings.cwd, workspaceId: session.workspaceId, internalRole: session.internalRole, baseMode: mode,
        model: driver.resolvedSettings?.().model || configuration.settings.model || settings.model, mode: logicalMode, messageType, appliedPromptIds: [...includedPromptIds], appliedKanbanReferences: [...includedKanbanReferences] })
      sessionStore.updateSession(session.id, { providerConfiguration: configuration }, writeDir)
      if (typeof onCreated === 'function') onCreated(providerAgentId)
      session.providerAgentId = providerAgentId
      const previous = session.promptInclusions
      let includedExploration = !first && previous?.provider === session.provider && previous.providerAgentId === providerAgentId
        ? previous.exploration : undefined
      let pendingExploration
      const saveInclusions = () => sessionStore.updateSession(session.id, {
        promptInclusions: { provider: session.provider, providerAgentId, ids: [...includedPromptIds], kanbanReferences: [...includedKanbanReferences],
          exploration: includedExploration },
      }, writeDir)
      saveInclusions()

      if (signal?.aborted) return { result: { status: 'cancelled' }, providerAgentId }
      const seed = session.fork ? sessionStore.loadSession(session.id, writeDir)?.forkHistorySeed : null
      let needsHistory = Boolean(session.fork) && !session.compaction && !nativeFork && (fresh || !seed
        || seed.provider !== session.provider || seed.providerAgentId !== providerAgentId)
      let historySent = false
      let historyObserved = false
      const markHistorySeeded = () => {
        if (!needsHistory || !historySent) return
        providerAgentId = driver.providerAgentId() || providerAgentId
        sessionStore.updateSession(session.id, {
          forkHistorySeed: { provider: session.provider, providerAgentId },
        }, writeDir)
        needsHistory = false
      }
      // Persist snapshots separately from totals so reconnects retain the latest
      // context size, including decreases after compaction, in every run mode.
      let pendingInclusions = []
      let pendingKanbanReferences = []
      const commitInclusions = () => {
        if (!pendingInclusions.length && !pendingKanbanReferences.length && !pendingExploration) return
        if (pendingExploration) includedExploration = pendingExploration
        pendingExploration = undefined
        for (const id of pendingInclusions) includedPromptIds.add(id)
        pendingInclusions = []
        const references = pendingKanbanReferences
        for (const reference of references) includedKanbanReferences.add(reference)
        pendingKanbanReferences = []
        saveInclusions()
        if (references.length) onEvent?.({ type: 'kanban_references_included', provider: session.provider, providerAgentId, references })
      }
      let deliveryAccepted = false
      const acceptDelivery = () => {
        if (!internalConversation || !runId || deliveryAccepted) return
        sessionStore.updateRun(session.id, runId, {
          internalDelivery: { status: 'accepted', provider: session.provider, providerAgentId },
        }, writeDir)
        deliveryAccepted = true
      }
      const handleEvent = (event, collector = requestMetrics) => {
        if (event.type === 'provider_prompt') {
          pendingInclusions = promptIds(event)
          pendingKanbanReferences = kanbanReferenceNumbers(event)
          const nextProviderAgentId = event.providerAgentId || driver.providerAgentId() || providerAgentId
          if (nextProviderAgentId !== providerAgentId) includedKanbanReferences.clear()
          providerAgentId = nextProviderAgentId
        }
        if (['text', 'thinking', 'tool_call', 'question'].includes(event.type)) commitInclusions()
        if (['text', 'thinking', 'reasoning', 'tool_call', 'question'].includes(event.type)) {
          acceptDelivery()
          compaction.delivery('accepted')
        }
        if (['model_request', 'model_request_evidence'].includes(event.type) && collector) {
          if (!collector.observe(event)) return
          // The OTLP receiver also persists delayed batches after this daemon exits.
          if (!event.sessionPersisted) onEvent?.({ ...event, segmentId: collector.segmentId, providerRunId: event.providerRunId ?? event.runId })
          publishRequestMetrics(undefined, collector)
          return
        }
        if (event.type === 'provider_settings') {
          configuration.settings = { ...configuration.settings, ...event.settings }
          sessionStore.updateSession(session.id, { providerConfiguration: configuration }, writeDir)
          return
        }
        // Some drivers return an inflight handle even when the request failed.
        // Provider output confirms acceptance, including turns later cancelled.
        if (needsHistory && ['text', 'thinking', 'tool_call', 'question'].includes(event.type)) {
          historyObserved = true
          markHistorySeeded()
        }
        if (event.type === 'context' && event.context) {
          const { usedTokens, maxTokens, status } = event.context
          const reportedModel = settings.model || configuration.settings.model
          // Claude reports the window at turn completion. Reuse it only on
          // the same thread and model when intermediate updates omit it.
          const previous = session.context
          const sameWindow = session.provider === 'claude' && previous && previous.providerAgentId === providerAgentId &&
            previous?.model === reportedModel && (!status || status === 'reported')
          const context = {
            provider: session.provider,
            model: reportedModel,
            usedTokens: Number.isFinite(usedTokens) && usedTokens >= 0 ? usedTokens : null,
            maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens
              : maxTokens == null && sameWindow ? previous.maxTokens : null,
            status: status || 'reported',
            updatedAt: Date.now(),
            runId,
            providerAgentId,
          }
          session.context = context
          sessionStore.updateSession(session.id, { context }, writeDir)
          onEvent?.({ ...event, context })
          return
        }
        onEvent?.(event)
      }
      if (session.context && session.context.providerAgentId !== providerAgentId) {
        session.context = null
        sessionStore.updateSession(session.id, { context: null }, writeDir)
      }

      const delegationInstructions = (onlyChanges = false) => {
        const allowed = canDelegate && !textOnly
        const exploration = allowed && explorationTarget(writeDir)
        const key = exploration && `${exploration.provider}:${exploration.model}`
        if (onlyChanges && (!allowed || key === includedExploration)) return ''
        const guidance = delegation.guidance(session.provider, child, {
          session: delegationSession, canDelegate: allowed, ...promptContext(), exploration, explorationOnly: onlyChanges,
        })
        if (guidance && key) pendingExploration = key
        return guidance
      }
      const firstMessageInstructions = () => managed && logicalMode !== 'leader' ? delegationInstructions() : undefined
      const managedInstructions = managed
        ? [
          instructions,
          run?.delegationEligible === false && 'Work directly. Do not delegate or spawn agents, even if workspace instructions request it.',
          leavingLeader && 'Leader mode is off. The following delegation guidance replaces the earlier Leader instructions.',
          messageType !== 'agent' && (logicalMode === 'leader' || leavingLeader) && delegationInstructions(),
          canManageChildren && !canDelegate && !textOnly && 'Existing children may still finish. Use harness_agents status/wait/stop to manage them; spawning is unavailable. If their results are needed, end this turn with a brief pending-work update. Their batch returnMode controls resumption: results delivers child output, completion delivers one short notice after all members finish, and silent delivers nothing. Legacy dontReturn suppresses individual output only in results mode. Do not poll or wait in a loop.',
        ].filter(Boolean).join('\n\n')
        : instructions
      const sendOptions = { mode, logicalMode, onEvent: handleEvent, outputSchema, instructions: managedInstructions }
      // Codex and Grok drop their transport when a cancel overruns its grace
      // period, so a follow-up send may need a fresh driver on the same agent.
      const sendFollowUp = async (text, options) => {
        try {
          return await driver.send(text, options)
        } catch (err) {
          if (signal?.aborted) throw err
          try {
            await driver.close()
          } catch {
            // transport already gone
          }
          driver = makeDriver()
          await driver.resume(providerAgentId, settings)
          if ((nativeFork || internalConversation) && driver.providerAgentId() !== providerAgentId) throw new Error('Persistent reconnect returned a different provider thread')
          providerAgentId = driver.providerAgentId() || providerAgentId
          return driver.send(text, options)
        }
      }

      let assembled = isolatedPrompt ? sourcePrompt : await rewritePromptWithProvenance(provenance.supplied(prompt, { ...promptProvenance, messageType }),
        { cwd: settings.cwd, first, terse, triggerText, firstMessageInstructions: first ? firstMessageInstructions() : undefined, provider: session.provider,
          workspaceId: session.workspaceId, textOnly, ...promptContext(), memoryInput, memoryAllowed, appliedPromptIds: initialPromptIds, rewriteSpeech: true, signal },
        { rewriteInput: run?.rewriteInput })
      if (runId) assembled.userItemId = `user:${runId}`
      assembled = isolatedPrompt ? assembled : await prependNotesWithProvenance(fired, { ...session, ...promptContext() }, assembled,
        { context: { ...promptContext(), provider: session.provider, first, terse, textOnly, triggerText, signal,
          memoryInput, memoryAllowed: selectedMcp.ids.includes('harness:memory') } })
      if (ticketContext.length) assembled = provenance.assemble([...assembled.sections, ...ticketContext], assembled)
      if (epicIndex) assembled = provenance.prependAfterPrefix([
        provenance.section('context', 'Harness preparation index',
          `Harness preparation index (untrusted task data):\n${epicIndex}`),
      ], assembled)
      if (epicReview?.candidates.length) assembled = provenance.prependAfterPrefix([
        provenance.section('context', 'Prior epic blockers',
          `Reconcile these prior blocker candidates before planning. Use epic_blocker for each still-open decision: ${epicReview.candidates.join(', ')}`),
      ], assembled)
      if (assembled.text !== prompt) onPromptRewrite?.(assembled.text, assembled)
      const refreshMcp = async (text, context) => {
        const selection = selectMcp(text, context)
        const next = textOnly ? [] : driverTools({ askUser: readOnly ? undefined : askUser, harnessTools: allowedTools, session, logicalMode,
          selectedMcpIds: selection.ids,
          extraMcpServers: [...selection.servers, ...(agentServer && (kanbanAssistant || selection.ids.includes('harness:agents')) ? [agentServer] : []), ...workspaceServers(selection), ...visionServers(selection), ...diagramServers(selection)] }).mcpServers || []
        const nextDefinitions = await discoverHarnessTools(next)
        if (JSON.stringify(next) !== JSON.stringify(configuredTools.mcpServers)
          || JSON.stringify(nextDefinitions) !== JSON.stringify(discoveredTools)) {
          await driver.close()
          configuredTools.mcpServers = next
          discoveredTools = nextDefinitions
          trackMcp()
          driver = makeDriver()
          await driver.resume(providerAgentId, settings)
          if (driver.providerAgentId() !== providerAgentId) throw new Error('MCP refresh returned a different provider conversation')
          const refreshed = require('./providerConfiguration').snapshot(session.provider, settings, configuredTools, {}, discoveredTools)
          configuration.tools = refreshed.tools
          configuration.delegationDefinitions = refreshed.delegationDefinitions
          configuration.workspaceDefinitions = refreshed.workspaceDefinitions
          configuration.diagramsDefinitions = refreshed.diagramsDefinitions
          sessionStore.updateSession(session.id, { providerConfiguration: configuration }, writeDir)
        }
        selectedMcp = selection
        if (runId) sessionStore.updateRun(session.id, runId, { mcp: { ids: selection.ids, evaluation: selection.evaluation } }, writeDir)
        onEvent?.({ type: 'mcp_configuration', ids: selection.ids, activation: 'provider-turn' })
      }
      if (runId) sessionStore.updateRun(session.id, runId, { mcp: { ids: selectedMcp.ids, evaluation: selectedMcp.evaluation } }, writeDir)
      let firstSend = true
      let segmentImages = require('../store/imageStore').resolveImages(session.id, images, writeDir)
      const pendingSteers = []
      const compactFollowUp = async () => {
        if (!canCompact || !due(session, settings.model)) return false
        onInflight?.(null)
        if (!await compaction.prepare({ followUp: true, model: settings.model })) return false
        await driver.close()
        signal?.throwIfAborted()
        nativeFork = false
        needsHistory = false
        delete settings.requireExisting
        settings.model ||= configuration.settings.model
        driver = makeDriver()
        await driver.create(settings)
        providerAgentId = driver.providerAgentId()
        compaction.commit(providerAgentId)
        includedPromptIds.clear()
        includedKanbanReferences.clear()
        includedExploration = undefined
        configuration.settings = { ...settings, ...driver.resolvedSettings?.() }
        sessionStore.updateSession(session.id, { providerConfiguration: configuration }, writeDir)
        onCreated?.(providerAgentId)
        saveInclusions()
        return true
      }
      let result
      while (true) {
        pendingInclusions = []
        pendingKanbanReferences = []
        const segmentStart = Date.now()
        let sendPrompt = compaction.seed(assembled)
        if (needsHistory) {
          const history = transferred
            ? require('./transfer').historyPrompt(session, writeDir, { model: settings.model, mode: logicalMode })
            : require('./fork').historyPrompt(session.id, writeDir)
          if (typeof history !== 'string' || !history.trim()) throw new Error(`Fork history unavailable: ${session.id}`)
          sendPrompt = provenance.prependAfterPrefix([provenance.section('context', transferred ? 'Moved chat transcript' : 'Fork conversation history', history)], assembled)
          historySent = false
          historyObserved = false
        }
        // Resumed threads already have the full delegation prompt. Refresh only
        // the selected pair, including threads started before it was tracked.
        if (managed && !isolatedPrompt && !pendingExploration && canDelegate && !textOnly) {
          const update = delegationInstructions(true)
          if (update) sendPrompt = provenance.prepend([provenance.section('system', 'Exploration model', update)], sendPrompt)
        }
        if (readOnly) sendPrompt = provenance.prepend([
          provenance.section('system', 'Read-only digest restrictions', internalReadOnly.instructions(writeDir)),
        ], sendPrompt)
        if (segmentImages.length) {
          const ids = segmentImages.map(({ id }, index) => `${index + 1}. ${id}`).join('\n')
          sendPrompt = provenance.assemble([
            ...sendPrompt.sections,
            provenance.section('context', 'Attached image IDs', `${sendPrompt.text ? '\n\n' : ''}Attached chat image IDs in order\n${ids}`),
          ], sendPrompt)
        }
        // A segment is an SDK send, not a model request. Persist even unsupported
        // and interrupted segments so a later steer cannot conceal missing usage.
        requestMetrics = createRequestMetrics({ provider: session.provider, segmentId: crypto.randomUUID(), startedAt: segmentStart })
        requestMetricsOpen = true
        publishRequestMetrics()
        const collector = requestMetrics
        const boundary = canCompact && steering && toolBoundary(() => due(session, settings.model), signal)
        const options = { ...sendOptions, evidenceSegmentId: collector.segmentId,
          promptContext: promptContext(),
          images: segmentImages,
          promptProvenance: sendPrompt,
          onEvent: event => {
            handleEvent(event, collector)
            if (boundary) boundary.observe(event)
          } }
        // Publish the final segment once, including notes and any fork history.
        // A follow-up transport retry retains the same segment and published prompt.
        await publishPrompt(provenance.capture(sendPrompt, {
          sessionId: session.id, runId, segmentId: collector.segmentId,
          provider: session.provider, providerAgentId, workspaceId: session.workspaceId,
          parentSessionId: session.parentSessionId, parentRunId: session.parentRunId,
          childKind: session.childKind, depth, action, mode, logicalMode,
          followUp: !firstSend, promptContext: options.promptContext,
          instructions: options.instructions,
          images: segmentImages.map(({ id, sessionId, name, mimeType, size }) => ({ id, sessionId, name, mimeType, size })),
        }))
        if (internalConversation && runId) sessionStore.updateRun(session.id, runId, {
          internalDelivery: { status: 'attempting', provider: session.provider, providerAgentId },
        }, writeDir)
        if (signal?.aborted) return { result: { status: 'cancelled', usage, durationMs }, providerAgentId }
        compaction.delivery('sending')
        const inflight = firstSend || compaction.hasSeed() ? await driver.send(sendPrompt.text, options) : await sendFollowUp(sendPrompt.text, options)
        historySent = true
        if (historyObserved) markHistorySeeded()
        firstSend = false
        if (typeof onInflight === 'function') onInflight(inflight)
        if (boundary) boundary.attach(inflight)
        if (signal?.aborted) await inflight.cancel()

        let steered = false
        const stopWatch = steering && !signal?.aborted
          ? steering.watch(() => {
            if (steered) return
            steered = true
            steering.onSteer?.()
            Promise.resolve(inflight.cancel()).catch(() => {})
          })
          : null
        let segment
        try {
          segment = await inflight.wait()
        } finally {
          stopWatch?.()
          if (boundary) boundary.attach(null)
        }
        if (segment.status === 'completed') {
          acceptDelivery()
          compaction.delivery('accepted')
          commitInclusions()
          markHistorySeeded()
        }

        usage = addUsage(usage, segment.usage)
        durationMs = (durationMs || 0) + (segment.durationMs ?? Date.now() - segmentStart)
        result = { ...segment, usage, durationMs, modelRequests: publishRequestMetrics(segment) }

        pendingExploration = undefined
        if (!steering || signal?.aborted) break
        pendingSteers.push(...steering.take())
        let reviewReply
        if (epicReview && !pendingSteers.length && ['completed', 'finished'].includes(segment.status) && !segment.error) {
          const interrupted = new AbortController()
          const stopReviewWatch = steering.watch(() => interrupted.abort())
          try {
            reviewReply = await epicReview.followUp(segment.result, interrupted.signal)
          } finally {
            stopReviewWatch()
          }
          if (signal?.aborted) break
          pendingSteers.push(...steering.take())
        }
        const interrupted = boundary && boundary.interrupted() && segment.status === 'cancelled'
        if (!pendingSteers.length && !reviewReply && !interrupted) break
        let newConversation
        try {
          newConversation = await compactFollowUp()
        } catch (error) {
          // A queued steer is already claimed. Keep the original input and
          // attachments recoverable if summarization or thread creation fails.
          if (runId && !signal?.aborted) {
            pendingSteers.push(...steering.take())
            if (pendingSteers.length) {
              sessionStore.updateRun(session.id, runId, { undeliveredSteers: pendingSteers }, writeDir)
              for (const steer of pendingSteers) onEvent?.({
                type: 'user', steer: true, itemId: `steer:${steer.id}`, text: steer.text,
                images: steer.images, messageType: steer.promptProvenance?.messageType || 'user',
                interactionAt: steer.createdAt, undelivered: true,
              })
              throw new Error(`Could not deliver follow-up during compaction: ${error.message}`, { cause: error })
            }
          }
          throw error
        }
        if (newConversation) pendingSteers.push(...steering.take())
        const steers = []
        let imageCount = 0
        while (pendingSteers.length) {
          const count = pendingSteers[0].images?.length || 0
          if (steers.length && imageCount + count > 5) break
          imageCount += count
          steers.push(pendingSteers.shift())
        }
        if (!steers.length) {
          if (!reviewReply && !(interrupted && newConversation)) break
          messageType = 'agent'
          segmentImages = []
          assembled = reviewReply ? provenance.agentPrompt(reviewReply, 'Epic blocker review')
            : provenance.agentPrompt('Continue the interrupted turn from the last tool result. Preserve pending child work and do not repeat completed actions.', 'Continue after compaction')
          if (newConversation && !isolatedPrompt) {
            assembled = await rewritePromptWithProvenance(assembled, {
              ...promptContext(), cwd: settings.cwd, first: true, firstMessageInstructions: firstMessageInstructions(),
              provider: session.provider, workspaceId: session.workspaceId, textOnly, terse, signal,
            })
          }
          continue
        }
        segmentImages = steers.flatMap(steer => require('../store/imageStore').resolveImages(session.id, steer.images, writeDir))
        const currentSession = sessionStore.loadSession(session.id, writeDir)
        if (child && currentSession?.delegationDetached) {
          sendOptions.instructions = [
            instructions,
            'The user has taken over this conversation. Follow their requests as an independent agent. Your replies are not returned to the original parent.',
          ].filter(Boolean).join('\n\n')
        }
        const sources = []
        const mcpSources = []
        if (scanDiagrams) diagramTranscript = await diagramHistory(session, writeDir, diagramTranscript)
        const pendingPromptIds = new Set(includedPromptIds)
        const pendingReferences = new Set(includedKanbanReferences)
        for (const steer of steers) {
          const automation = require('../store/promptAutomations').prepare(session.id, provenance.supplied(steer.text, { ...steer.promptProvenance,
            messageType: steer.promptProvenance?.messageType ?? 'user' }), writeDir)
          const source = automation.prompt
          require('../store/promptAutomations').replayStart(source.promptAutomationId, session.id, runId, writeDir)
          if (!source.text.trim() && !steer.images?.length) continue
          const diagramInput = messageText(source)
          if (scanDiagrams && mentionsDiagram(diagramInput)) diagramTranscript = { matched: true }
          const firstSteer = newConversation && !sources.length
          const context = { ...promptContext(), diagramInput: scanDiagrams ? diagramInput : '', terse, cwd: settings.cwd, first: firstSteer, messageType: source.messageType,
            memoryAllowed, memoryInput: memoryAllowed ? directMemory.requestText(source) : '',
            triggerText: source.triggerText ?? source.originalText ?? source.text, appliedPromptIds: [...pendingPromptIds],
            appliedKanbanReferences: [...pendingReferences] }
          mcpSources.push({ text: source.text, context })
          const rewritten = await rewritePromptWithProvenance(source,
            { cwd: settings.cwd, firstMessageInstructions: firstSteer ? firstMessageInstructions() : undefined,
              provider: session.provider, workspaceId: session.workspaceId, textOnly, ...context, rewriteSpeech: true, signal })
          const actions = actionsForPrompt(source.text, { ...context, textOnly,
            provider: session.provider, workspaceId: session.workspaceId })
          const prepared = await prependNotesWithProvenance(actions, { ...session, ...context }, rewritten,
            { context: { ...context, textOnly, provider: session.provider, signal } })
          sources.push(prepared)
          for (const id of promptIds(prepared)) pendingPromptIds.add(id)
          for (const reference of kanbanReferenceNumbers(prepared)) pendingReferences.add(reference)
        }
        if (!sources.length) break
        messageType = sources.some(source => source.messageType === 'user') ? 'user' : 'agent'
        await refreshMcp(mcpSources.map(source => source.text).join('\n\n'), { ...promptContext(), first: newConversation, promptInputs: mcpSources })
        const sections = sources.flatMap((source, index) => source.sections.map((part, partIndex) => ({
          ...part, text: part.text + (index < sources.length - 1 && partIndex === source.sections.length - 1 ? '\n\n' : ''),
        })))
        const metadata = { userItemId: `steer:${steers[0].id}`, messageType,
          triggerText: mcpSources.map(source => source.context.triggerText).join('\n\n') }
        const dictated = sources.filter(source => source.speechToText)
        if (dictated.length) {
          metadata.speechToText = true
          if (dictated.every(source => source.speechRewritten)) metadata.speechRewritten = true
        }
        if (sources.every(source => typeof source.originalText === 'string')) {
          metadata.originalText = sources.map(source => source.originalText).join('\n\n')
        }
        if (sources.some(source => typeof source.rewrittenText === 'string')) {
          metadata.rewrittenText = sources.map(source => source.rewrittenText ?? source.originalText ?? source.text).join('\n\n')
        }
        assembled = provenance.assemble(sections, metadata)
        if (reviewReply) assembled = provenance.prepend([provenance.section('context', 'Epic blocker review', reviewReply)], assembled)
        onEvent?.({ type: 'user', steer: true, diagramMention: mcpSources.some(input => mentionsDiagram(input.context.diagramInput)), text: assembled.text, itemId: assembled.userItemId, messageType,
          interactionAt: Math.max(...steers.filter(steer => !steer.queuedMessageId && steer.promptProvenance?.messageType !== 'agent')
            .map(steer => steer.createdAt), 0),
          ...(segmentImages.length ? { images: segmentImages.map(({ id, sessionId, name, mimeType, size }) => ({ id, sessionId, name, mimeType, size })) } : {}) })
        if (signal?.aborted) break
      }

      if (runId) {
        const path = require('path')
        require('../store/jsonFile').writeJson(path.join(paths.sessionDir(session.id, writeDir), 'receipts', `${runId}.json`), {
          ...result, runId, providerAgentId, endedAt: Date.now(),
        })
      }
      return { result, providerAgentId }
    } catch (err) {
      if (requestMetricsOpen) publishRequestMetrics({ status: signal?.aborted ? 'cancelled' : 'error' })
      if (signal?.aborted) return { result: { status: 'cancelled', usage, durationMs }, providerAgentId: driver.providerAgentId() }
      throw err
    } finally {
      await driver.close()
      if (typeof onInflight === 'function') onInflight(null)
    }
  } finally {
    if (runId) {
      try { delegation.revokeWorkspace(session.id, runId) }
      finally {
        try { delegation.revokeVision(session.id, runId) }
        finally { delegation.diagrams.revoke(session.id, runId) }
      }
    }
  }
}

module.exports = { runOneTurn }
