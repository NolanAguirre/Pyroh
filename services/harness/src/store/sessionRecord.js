const fs = require('fs')
const crypto = require('crypto')
const paths = require('./paths')
const workspaceStore = require('./workspaceStore')
const sessionIndex = require('./sessionIndex')
const { readJson, readJsonAsync, writeJson, ensureDir } = require('./jsonFile')
const { listProviders } = require('../agents/driver')
const { normalizeCodexOptions } = require('../agents/providers/codexOptions')
const { normalizeGrokOptions } = require('../agents/providers/grokOptions')
const { normalizeClaudeOptions } = require('../agents/providers/claudeOptions')
const { withAncestry, withAncestryAsync } = require('./sessionAncestry')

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

const writeSession = (next, writeDir) => {
  next = withAncestry(next, writeDir)
  const file = paths.sessionFile(next.id, writeDir)
  // The idle event and session state share one atomic write. Delivery is separate.
  try {
    next = require('./idleNotifications').capture(readJson(file, null), next)
  } catch (err) {
    process.stderr.write(`idle notification capture: ${err.code || 'unavailable'}\n`)
  }
  writeJson(file, next)
  sessionIndex.upsert(next, fs.statSync(file).mtimeMs, writeDir)
  return next
}

const createSession = ({ workspaceId, provider, model, codex, grok, claude, summarySource, briefing = false, briefingPrune = false, briefingSource, kanbanTarget, continuationSource }, writeDir) => {
  if (!listProviders().includes(provider)) throw new Error(`unknown provider: ${provider}`)
  const providerOptions = provider === 'codex' ? { codex: normalizeCodexOptions(codex) }
    : provider === 'grok' ? { grok: normalizeGrokOptions(grok) }
      : provider === 'claude' ? { claude: normalizeClaudeOptions(claude) }
        : {}
  if (!workspaceId) throw new Error('workspaceId is required')
  const workspace = workspaceStore.loadWorkspace(workspaceId, writeDir)
  if (!workspace) throw new Error(`workspace not found: ${workspaceId}`)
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
  const id = continuationSource
    ? `s_${crypto.createHash('sha256').update(JSON.stringify(['continuation', continuationSource.sessionId, continuationSource.retryKey])).digest('hex').slice(0, 32)}`
    : summarySource
    ? `s_${crypto.createHash('sha256').update(`summary:${summarySource.sessionId}`).digest('hex').slice(0, 32)}`
    : briefing ? `s_${crypto.createHash('sha256').update(briefingSource ? `briefing:${briefingSource.jobId}` : 'harness-briefing').digest('hex').slice(0, 32)}` : genId('s')
  // Completion retries reuse this identity even if the caller died before
  // saving the newly created session in its handoff receipt.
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
    ...providerOptions,
    cwd: workspace.cwd,
    ...(continuationSource ? { continuationSource, sourceSessionId: continuationSource.sessionId } : {}),
    providerAgentId: null,
    name: null,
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
  const session = loadSession(sessionId, writeDir)
  if (!session) throw new Error(`session not found: ${sessionId}`)
  const next = withAncestry(persistableSession({ ...session, ...patch, updatedAt: Date.now() }), writeDir)
  writeSession(next, writeDir)
  return withResolvedCwd(next, writeDir)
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
}
