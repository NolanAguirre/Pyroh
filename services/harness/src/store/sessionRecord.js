const fs = require('fs')
const crypto = require('crypto')
const paths = require('./paths')
const workspaceStore = require('./workspaceStore')
const sessionIndex = require('./sessionIndex')
const kanbanCardIds = require('./kanbanCardIds')
const { writeLineage } = require('./groups/relationships')
const { notifyIdle, notifyFinish, notifyWork } = require('../harness/agentEvents')
const { readJson, readJsonAsync, writeJson, ensureDir } = require('./jsonFile')
const { listProviders } = require('../agents/driver')
const { normalizeCodexOptions } = require('../agents/providers/codexOptions')
const { normalizeGrokOptions } = require('../agents/providers/grokOptions')
const { normalizeClaudeOptions } = require('../agents/providers/claudeOptions')
const { withAncestry, withAncestryAsync, withDistributedAncestry } = require('./sessionAncestry')

const genId = (prefix) => `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`

const emptyTotals = () => ({
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0 },
  durationMs: 0,
})

const persistableSession = (session) => {
  const { logPath, eventsPath, ...stored } = session
  return stored
}

const withCwd = (session, cwd, writeDir) => ({
  ...persistableSession(session),
  cwd,
  logPath: paths.daemonLog(session.id, writeDir),
  eventsPath: paths.eventsFile(session.id, writeDir),
})

const withResolvedCwd = (session, writeDir) => {
  if (!session) return session
  return withCwd(session, workspaceStore.resolveSessionCwd(session, writeDir), writeDir)
}

const withResolvedCwdAsync = async (session, writeDir, workspaces) => {
  if (!session) return session
  return withCwd(session, await workspaceStore.resolveSessionCwdAsync(session, writeDir, workspaces), writeDir)
}

const writeSession = (next, writeDir, identityOptions = {}) => {
  next = withAncestry(next, writeDir)
  const file = paths.sessionFile(next.id, writeDir)
  const previous = readJson(file, null)
  if (previous?.distributedIdentity && !Object.hasOwn(next, 'distributedIdentity')) {
    next = { ...next, distributedIdentity: previous.distributedIdentity }
  }
  if (next.distributedIdentity && JSON.stringify(next.distributedIdentity) !== JSON.stringify(previous?.distributedIdentity)) {
    const identities = require('../distributed/identity').createIdentityService({ ...identityOptions, writeDir })
    const binding = identities.getSession(next.id)
    if (!binding) throw Object.assign(new Error('Bind the distributed session before persisting its identity'), { code: 'id_conflict' })
    const projected = withDistributedAncestry(next, binding)
    const { same } = require('../distributed/identity/state')
    const oldIdentity = previous?.distributedIdentity
    const nextIdentity = projected.distributedIdentity
    const reenrolled = oldIdentity && identities.isRetiredPeer(oldIdentity.installationPeerId || oldIdentity.owner.peerId)
    const reassigned = oldIdentity && nextIdentity.ownershipRevision > (oldIdentity.ownershipRevision || 0) &&
      nextIdentity.ref.sessionId === oldIdentity.ref.sessionId && same(nextIdentity.origin, oldIdentity.origin) &&
      same(nextIdentity.ancestry, oldIdentity.ancestry) && nextIdentity.owner.epoch >= oldIdentity.owner.epoch
    if (!same(next.distributedIdentity, nextIdentity) || (oldIdentity && !reenrolled && !reassigned)) {
      throw Object.assign(new Error('Distributed identity changes require canonical ownership projection'), { code: 'id_conflict', status: 409 })
    }
    if (previous?.distributedIdentity) next.distributedIdentityHistory = [...(previous.distributedIdentityHistory || []), previous.distributedIdentity]
  }
  if (previous?.distributedIdentity && !next.distributedIdentity) {
    throw Object.assign(new Error('Distributed session identity cannot be removed'), { code: 'id_conflict', status: 409 })
  }
  // The idle event and session state share one atomic write. Delivery is separate.
  try {
    next = require('./idleNotifications').capture(previous, next)
  } catch (err) {
    process.stderr.write(`idle notification capture: ${err.code || 'unavailable'}\n`)
  }
  writeLineage(file, previous, next, writeDir)
  sessionIndex.upsert(next, fs.statSync(file).mtimeMs, writeDir)
  if (previous && previous.status !== 'idle' && next.status === 'idle') {
    // Let synchronous finalization release the session lease first.
    setImmediate(() => notifyIdle(next.id, writeDir))
  } else if (previous && previous.status !== next.status) {
    if (['finished', 'stopped', 'paused', 'error', 'disconnected', 'completed', 'subagent'].includes(next.status)) {
      setImmediate(() => notifyFinish(next.id, null, writeDir))
    } else if (next.status === 'queued') {
      setImmediate(() => notifyWork('run-after', writeDir))
    }
  }
  return next
}

const createSession = ({ workspaceId, provider, model, codex, grok, claude, summarySource, briefing = false, briefingPrune = false, briefingSource, kanbanTarget, continuationSource, epicJob, aiArchive = false }, writeDir) => {
  if (!listProviders().includes(provider)) throw new Error(`unknown provider: ${provider}`)
  const providerOptions = provider === 'codex' ? { codex: normalizeCodexOptions(codex) }
    : provider === 'grok' ? { grok: normalizeGrokOptions(grok) }
      : provider === 'claude' ? { claude: normalizeClaudeOptions(claude) }
        : {}
  if (!workspaceId) throw new Error('workspaceId is required')
  const workspace = workspaceStore.loadWorkspace(workspaceId, writeDir)
  if (!workspace) throw new Error(`workspace not found: ${workspaceId}`)
  if (aiArchive && (workspaceId !== workspaceStore.SYSTEM_WORKSPACE_ID || summarySource || briefing ||
      briefingPrune || briefingSource || kanbanTarget || continuationSource || epicJob)) {
    throw new Error('AI archive requires its own internal system session')
  }
  if (briefingPrune) {
    if (workspaceId !== workspaceStore.SYSTEM_WORKSPACE_ID || summarySource || briefing || briefingSource || kanbanTarget) {
      throw new Error('Digest pruning requires its own internal system session')
    }
    require('../harness/internalReadOnly').assertMode({ internalReadOnly: true, provider }, 'ask')
  }
  if (briefing && (workspaceId !== workspaceStore.SYSTEM_WORKSPACE_ID || summarySource)) {
    throw new Error('Briefing requires its internal session')
  }
  if (briefingSource && (!briefing || !['jobId', 'sessionId', 'workspaceId']
    .every(key => typeof briefingSource[key] === 'string' && briefingSource[key].trim()))) {
    throw new Error('Source briefing requires its job, session, and workspace identity')
  }
  if (kanbanTarget && (workspaceId !== workspaceStore.KANBAN_WORKSPACE_ID || summarySource || briefing || !kanbanTarget.boardId)) {
    throw new Error('Kanban requests require their internal session and target board')
  }
  if (continuationSource && (!continuationSource.sessionId || !continuationSource.retryKey ||
      summarySource || briefing || briefingPrune || kanbanTarget)) throw new Error('Invalid continuation source')
  if (epicJob && (summarySource || briefing || briefingPrune || kanbanTarget || continuationSource ||
      !['executionId', 'ticketId'].every(key => typeof epicJob[key] === 'string' && /^[0-9a-f-]{36}$/i.test(epicJob[key])) ||
      ![1, 2].includes(epicJob.attempt))) throw new Error('Invalid epic worker identity')
  const id = epicJob
    ? `s_${crypto.createHash('sha256').update(JSON.stringify(['epic-job', epicJob.executionId, epicJob.ticketId, epicJob.attempt])).digest('hex').slice(0, 32)}`
    : continuationSource
    ? `s_${crypto.createHash('sha256').update(JSON.stringify(['continuation', continuationSource.sessionId, continuationSource.retryKey])).digest('hex').slice(0, 32)}`
    : summarySource
    ? `s_${crypto.createHash('sha256').update(`summary:${summarySource.sessionId}${summarySource.seedJobId ? `:${summarySource.seedJobId}` : ''}`).digest('hex').slice(0, 32)}`
    : briefing ? `s_${crypto.createHash('sha256').update(briefingSource ? `briefing:${briefingSource.jobId}` : 'harness-briefing').digest('hex').slice(0, 32)}` : genId('s')
  // Completion retries reuse this identity even if the caller died before
  // saving the newly created session in its handoff receipt.
  if (epicJob) {
    const existing = loadSession(id, writeDir)
    if (existing) {
      if (existing.workspaceId !== workspaceId || JSON.stringify(existing.epicJob) !== JSON.stringify(epicJob)) throw new Error('Epic worker identity conflict')
      return existing
    }
  }
  if (continuationSource) {
    const existing = loadSession(id, writeDir)
    if (existing) {
      if (existing.workspaceId !== workspaceId ||
          existing.continuationSource?.sessionId !== continuationSource.sessionId ||
          existing.continuationSource?.retryKey !== continuationSource.retryKey) throw new Error('Continuation session identity conflict')
      return existing
    }
  }
  const now = Date.now()
  paths.rememberSession(id, workspaceId, writeDir)
  const session = {
    id,
    parentSessionId: null,
    rootSessionId: id,
    lineage: [],
    depth: 0,
    workspaceId,
    provider,
    model: model || null,
    ...(summarySource ? { internalRole: 'session-summarizer', summarySource } : {}),
    ...(briefing ? { internalRole: 'harness-briefing' } : {}),
    ...(briefingPrune ? { internalRole: 'harness-briefing-prune', internalReadOnly: true, mode: 'ask' } : {}),
    ...(briefingSource ? { briefingSource } : {}),
    ...(kanbanTarget ? { internalRole: 'kanban-assistant', kanbanTarget } : {}),
    ...(epicJob ? { epicJob, mode: 'agent', kanbanCardIds: kanbanCardIds(epicJob.ticketId) } : {}),
    ...providerOptions,
    cwd: workspace.cwd,
    ...(continuationSource ? { continuationSource, sourceSessionId: continuationSource.sessionId } : {}),
    providerAgentId: null,
    name: aiArchive ? 'AI archive' : null,
    ...(aiArchive ? { internalRole: 'ai-archive', mode: 'ask' } : {}),
    status: 'idle',
    archived: false,
    pinned: false,
    totals: emptyTotals(),
    createdAt: now,
    updatedAt: now,
  }
  writeSession(session, writeDir)
  ensureDir(paths.runsDir(id, writeDir))
  ensureDir(paths.questionsDir(id, writeDir))
  return withResolvedCwd(session, writeDir)
}

const loadSession = (sessionId, writeDir) =>
  withResolvedCwd(withAncestry(readJson(paths.sessionFile(sessionId, writeDir), null), writeDir), writeDir)

const loadSessionAsync = async (sessionId, writeDir, workspaces) =>
  withResolvedCwdAsync(await withAncestryAsync(await readJsonAsync(paths.sessionFile(sessionId, writeDir), null), writeDir), writeDir, workspaces)

const updateSession = (sessionId, patch, writeDir) => {
  if (Object.hasOwn(patch, 'distributedIdentity') || Object.hasOwn(patch, 'distributedIdentityHistory')) {
    throw Object.assign(new Error('Distributed session identities require the explicit binding API'), { code: 'id_conflict', status: 409 })
  }
  const session = loadSession(sessionId, writeDir)
  if (!session) throw new Error(`session not found: ${sessionId}`)
  const next = withAncestry(persistableSession({ ...session, ...patch, updatedAt: Date.now() }), writeDir)
  writeSession(next, writeDir)
  return withResolvedCwd(next, writeDir)
}

// Native records opt in only at an explicit distributed boundary. The registry
// commits first, so a crash before the projection write is safe to retry.
const bindDistributedSession = (sessionId, options = {}, writeDir, seen = new Set()) => {
  require('../distributed/contracts/protocol').validateContract('localId', sessionId)
  if (seen.has(sessionId)) throw new Error('Distributed session ancestry cycle')
  seen.add(sessionId)
  const session = loadSession(sessionId, writeDir)
  if (!session) throw new Error(`session not found: ${sessionId}`)
  workspaceStore.ensureDistributedWorkspace(session.workspaceId, writeDir)
  const identities = require('../distributed/identity').createIdentityService({ ...options, writeDir })
  if (options.committedState) {
    const binding = identities.projectOwnership({ committedState: options.committedState,
      localSessionId: sessionId, localWorkspaceId: session.workspaceId })
    return withResolvedCwd(writeSession(withDistributedAncestry(persistableSession(session), binding), writeDir, options), writeDir)
  }
  const existing = identities.getSession(sessionId)
  let parent = options.parent || null
  if (!existing && !options.ancestry && !parent && session.parentSessionId) {
    if (!session.parentRunId) throw new Error('Distributed child ancestry requires the original parent run ID')
    const parentSession = bindDistributedSession(session.parentSessionId,
      { ownership: options.ownership, anchorDir: options.anchorDir }, writeDir, seen)
    const nativeRun = readJson(paths.runFile(session.parentSessionId, session.parentRunId, writeDir))
    if (!nativeRun || nativeRun.sessionId !== session.parentSessionId) throw new Error('Original parent run is unavailable')
    const parentRun = identities.bindRun({ localSessionId: session.parentSessionId, localRunId: session.parentRunId })
    parent = { ref: parentRun.ownershipRevision === undefined ? parentRun.ref : parentRun.origin,
      ancestry: parentSession.distributedIdentity.ancestry }
  }
  const binding = identities.bindSession({ localSessionId: sessionId, localWorkspaceId: session.workspaceId,
    sessionId: options.sessionId || existing?.ref.sessionId, origin: options.origin || existing?.origin,
    owner: options.owner || existing?.owner, ancestry: options.ancestry || existing?.ancestry, parent })
  return withResolvedCwd(writeSession(withDistributedAncestry(persistableSession(session), binding), writeDir, options), writeDir)
}

const bindDistributedRun = (sessionId, runId, options = {}, writeDir) => {
  const { validateContract } = require('../distributed/contracts/protocol')
  validateContract('localId', sessionId)
  validateContract('localId', runId)
  const run = readJson(paths.runFile(sessionId, runId, writeDir))
  if (!run || run.sessionId !== sessionId) throw new Error('Native run does not belong to the session')
  bindDistributedSession(sessionId, { ownership: options.ownership, anchorDir: options.anchorDir }, writeDir)
  return require('../distributed/identity').createIdentityService({ ...options, writeDir }).bindRun({
    localSessionId: sessionId, localRunId: runId, runId: options.runId, originPeerId: options.originPeerId,
  })
}

module.exports = {
  genId,
  emptyTotals,
  persistableSession,
  withCwd,
  withResolvedCwd,
  writeSession,
  createSession,
  loadSession,
  loadSessionAsync,
  updateSession,
  bindDistributedSession,
  bindDistributedRun,
}
