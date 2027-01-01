const fs = require('fs')
const path = require('path')
const express = require('express')
const config = require('../config')
const paths = require('../store/paths')
const Harness = require('../harness/Harness')
const sessionStore = require('../store/sessionStore')
const { readForkHistory } = require('../harness/fork')
const uiSettings = require('../store/uiSettings')
const { resolveWorkDir, listWorkDirs, renameWorkDir } = require('../store/workDir')
const { streamSession } = require('./sse')
const { readCatalog } = require('../agents/modelCatalog')
const registry = require('../registry')
const prompts = require('../prompts')
const { TRIGGERS, NEGATIVE_TRIGGERS } = require('../prompt/triggers')
const composerActions = require('./composerActions')
const submissionStore = require('../store/submissionStore')
const imageStore = require('../store/imageStore')
const { rewritePrompt } = require('../prompt/rewrite')
const { sessionContext } = require('../prompt/context')
const { correctText } = require('../spellcheck')
const questionStore = require('../store/questionStore')
const workspaceStore = require('../store/workspaceStore')
const checkpointStore = require('../store/checkpointStore')
const remotes = require('./remotes')

const router = express.Router()

router.use('/file-watcher', require('../distributed/http/auth').localAdministration, require('./fileWatcher').protect)
router.get('/file-watcher/health', require('../routes/fileWatcherHealth'))
router.get('/file-watcher/watches', require('../routes/listFileWatches'))
router.post('/file-watcher/watches', require('../routes/createFileWatch'))
router.get('/file-watcher/watches/:id', require('../routes/getFileWatch'))
router.patch('/file-watcher/watches/:id', require('../routes/updateFileWatch'))
router.delete('/file-watcher/watches/:id', require('../routes/deleteFileWatch'))
router.get('/file-watcher/watches/:id/grep', require('../routes/grepFileWatch'))

router.get('/sessions/:id/completion-notification', require('../routes/getCompletionNotification'))
router.put('/sessions/:id/completion-notification', require('../routes/saveCompletionNotification'))
router.post('/completion-notifications/speech/claim', require('../routes/claimCompletionSpeech'))
router.post('/completion-notifications/:id/speech', require('../routes/finishCompletionSpeech'))
router.post('/completion-notifications/local/claim', require('../routes/claimCompletionLocal'))
router.post('/completion-notifications/:id/local', require('../routes/finishCompletionLocal'))

router.get('/push/config', require('../routes/getPushConfig'))
router.post('/push/subscriptions/status', require('../routes/getPushSubscription'))
router.put('/push/subscriptions', require('../routes/savePushSubscription'))
router.delete('/push/subscriptions', require('../routes/deletePushSubscription'))

router.get('/usage', require('../routes/getUsage'))
router.post('/speech-rewrite', require('../routes/rewriteSpeech'))

router.get('/briefing', require('../routes/getBriefing'))
router.post('/briefing', require('../routes/requestBriefing'))
router.post('/briefing/prune', require('../routes/pruneBriefing'))
router.post('/briefing/acknowledge', require('../routes/acknowledgeBriefing'))
router.post('/kanban/requests', require('../routes/requestKanbanAssistant'))
router.get('/kanban/requests/:id', require('../routes/getKanbanAssistant'))
router.get('/kanban/sessions', require('../routes/listKanbanSessions'))
router.get('/dictation', require('../routes/getDictation'))
router.post('/dictation/notes', require('../routes/addDictationNote'))
router.delete('/dictation/notes', require('../routes/clearDictationNotes'))
router.delete('/dictation/notes/:id', require('../routes/removeDictationNote'))
router.post('/dictation/summary', require('../routes/summarizeDictation'))
router.get('/epic-executions', require('../routes/listEpicExecutions'))
router.get('/epic-executions/:id', require('../routes/getEpicExecution'))
router.post('/epic-executions/:id/control', require('../routes/controlEpicExecution'))

router.get('/session-defaults', require('../routes/getSessionDefaults'))
router.put('/session-defaults', require('../routes/saveSessionDefaults'))
router.patch('/workspaces/:id/session-defaults', require('../routes/patchWorkspaceSessionDefaults'))
router.get('/workspaces/:id/deployments', require('../routes/getWorkspaceDeployments'))
router.get('/model-settings', require('../routes/getModelSettings'))
router.patch('/model-settings', require('../routes/patchModelSettings'))

router.get('/council/config', require('../routes/getCouncilConfig'))
router.put('/council/config', require('../routes/saveCouncilConfig'))
router.get('/council/history', require('../routes/listCouncilHistory'))
router.post('/council/runs', require('../routes/startCouncilRun'))
router.get('/council/runs', require('../routes/listCouncilRuns'))
router.get('/council/runs/:id', require('../routes/getCouncilRun'))
router.post('/council/runs/:id/stop', require('../routes/stopCouncilRun'))
router.post('/council/runs/:id/retry', require('../routes/retryCouncilRun'))

router.get('/workspaces/:workspaceId/vision/attachments/:id', require('../routes/getVisionAttachment'))
router.get('/vision-mode/settings', require('../routes/getVisionModeSettings'))
router.put('/vision-mode/settings', require('../routes/saveVisionModeSettings'))
router.post('/vision-mode/runs', require('../routes/startVisionModeRun'))
router.get('/vision-mode/runs', require('../routes/listVisionModeRuns'))
router.get('/vision-mode/runs/:id', require('../routes/getVisionModeRun'))
router.post('/vision-mode/runs/:id/stop', require('../routes/stopVisionModeRun'))
router.post('/vision-mode/runs/:id/answer', require('../routes/answerVisionModeRun'))
router.post('/vision-mode/runs/:id/retry', require('../routes/retryVisionModeRun'))
router.post('/vision-mode/runs/:id/resume', require('../routes/resumeVisionModeRun'))

router.get('/discovery/identity', require('../routes/getDiscoveryIdentity'))
router.post('/discovery/lan', require('../routes/lookupLan'))
router.get('/discovery/lan/search', require('../routes/searchLan'))
router.get('/remotes', require('../routes/getRemotes'))

router.put('/remotes', require('../routes/saveRemotes'))

router.post('/sessions/:id/prompt-evaluation', require('../routes/evaluatePrompt'))
router.patch('/sessions/:id/run-after', require('../routes/updateRunAfter'))

const sendSessionList = async (req, res, workspaceId, fields = 'list') => {
  const { orderBy = 'createdAt', order = 'desc', limit, active, includeAttached } = req.query
  if (includeAttached !== undefined && !['true', 'false'].includes(includeAttached)) {
    return res.status(400).json({ error: 'includeAttached must be true or false' })
  }
  if (active !== undefined && !['true', 'false'].includes(active)) {
    return res.status(400).json({ error: 'active must be true or false' })
  }
  if (!['createdAt', 'updatedAt'].includes(orderBy)) {
    return res.status(400).json({ error: 'orderBy must be createdAt or updatedAt' })
  }
  if (!['asc', 'desc'].includes(order)) {
    return res.status(400).json({ error: 'order must be asc or desc' })
  }
  if (limit !== undefined && (
    typeof limit !== 'string' || !/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit))
  )) {
    return res.status(400).json({ error: 'limit must be a positive integer' })
  }
  res.json({ sessions: await Harness.list(workspaceId, {
    includeArchived: req.query.includeArchived === 'true',
    includeAttached: includeAttached === 'true',
    active: active === undefined ? undefined : active === 'true',
    orderBy,
    order,
    limit: limit === undefined ? undefined : Number(limit),
    fields,
  }) })
}

router.get('/providers', require('../routes/getProviders'))

// List directories under the configured base path so the UI can pick a work
// dir. `path` (default = base) must resolve inside the base.
router.get('/workdir', (req, res) => {
  res.set('Cache-Control', 'no-store')
  try {
    res.json(listWorkDirs(req.query.path))
  } catch (err) {
    res.status(400).json({ error: err && err.message ? err.message : String(err) })
  }
})

router.get('/workspaces', async (_req, res) => {
  const workspaces = (await Harness.listWorkspaces()).filter((workspace) => !workspace.deleted)
  require('../harness/sidebarSessions').warmWorkspaces(workspaces.map(workspace => workspace.id))
  res.json({ workspaces })
})

router.post('/workspaces', (req, res) => {
  const { name, cwd } = req.body || {}
  let resolvedCwd
  try {
    resolvedCwd = resolveWorkDir(cwd)
  } catch (err) {
    return res.status(400).json({ error: err && err.message ? err.message : String(err) })
  }
  const workspace = Harness.createWorkspace({ name, cwd: resolvedCwd })
  res.status(201).json({ workspace })
})

router.get('/workspaces/:id', async (req, res) => {
  const workspace = await Harness.getWorkspace(req.params.id)
  if (!workspace) return res.status(404).json({ error: 'workspace not found' })
  res.json({ workspace })
})

// A new cwd renames the repo folder, then stores the new path. A name-only
// patch leaves the folder where it is.
const saveWorkspacePatch = async (id, patch) => {
  if (patch.cwd === undefined) return Harness.updateWorkspace(id, patch)
  const current = await Harness.getWorkspace(id)
  if (!current) throw Object.assign(new Error('workspace not found'), { status: 404 })
  if (path.resolve(current.cwd) === patch.cwd) return Harness.updateWorkspace(id, patch)
  const active = await Harness.list(id, { includeArchived: true, active: true, fields: 'list' })
  if (active.length) {
    throw Object.assign(new Error('Stop running sessions before renaming this directory'), { status: 409 })
  }
  const moved = renameWorkDir(current.cwd, patch.cwd)
  try {
    return Harness.updateWorkspace(id, patch)
  } catch (err) {
    if (moved) {
      try { renameWorkDir(patch.cwd, current.cwd) } catch { /* keep the original error */ }
    }
    throw err
  }
}

router.patch('/workspaces/:id', async (req, res) => {
  const { name, cwd, deleted, favorite } = req.body || {}
  const patch = {}
  if (name !== undefined) {
    const trimmed = String(name).trim()
    if (!trimmed) return res.status(400).json({ error: 'name is required' })
    patch.name = trimmed
  }
  if (deleted !== undefined) {
    if (typeof deleted !== 'boolean') return res.status(400).json({ error: 'deleted must be a boolean' })
    patch.deleted = deleted
  }
  if (favorite !== undefined) {
    if (typeof favorite !== 'boolean') return res.status(400).json({ error: 'favorite must be a boolean' })
    patch.favorite = favorite
  }
  if (cwd !== undefined) {
    try {
      patch.cwd = resolveWorkDir(cwd)
    } catch (err) {
      return res.status(400).json({ error: err && err.message ? err.message : String(err) })
    }
  }
  try {
    res.json({ workspace: await saveWorkspacePatch(req.params.id, patch) })
  } catch (err) {
    const message = err && err.message ? err.message : String(err)
    const code = err.status || (message.includes('not found') ? 404 : 400)
    res.status(code).json({ error: message })
  }
})

// Registry: `GET` lists allowed modes and panels; `/explain` returns every
// entry with its decision and the mode × tool matrix; `/rules` reads or
// replaces the rule list. Without a workspace these use global scope.
const providerQuery = (req) => (typeof req.query.provider === 'string' && req.query.provider) || undefined

// `?surface=` narrows mode lists to one surface, such as session or kanban-epic.
const listQuery = (req) => ({
  provider: providerQuery(req),
  surface: req.query.surface === undefined ? undefined : String(req.query.surface),
})

const sendError = (res, err) => res.status(err.status || 400).json({ error: err && err.message ? err.message : String(err) })

router.get('/workspaces/:id/diagrams', require('../routes/listDiagrams'))
router.post('/workspaces/:id/diagrams', require('../routes/createDiagram'))
router.get('/workspaces/:id/diagrams/:diagramId', require('../routes/getDiagram'))
router.put('/workspaces/:id/diagrams/:diagramId', require('../routes/updateDiagram'))
router.delete('/workspaces/:id/diagrams/:diagramId', require('../routes/deleteDiagram'))

router.get('/workspaces/:id/modes/:mode/reports/:groupId', require('../routes/getModeReport'))

// Allowed modes for the workspace, built-ins included.
router.get('/workspaces/:id/modes', async (req, res) => {
  const workspace = await Harness.getWorkspace(req.params.id)
  if (!workspace) return res.status(404).json({ error: 'workspace not found' })
  try {
    res.json({ modes: registry.listAllowed(workspace, listQuery(req)).modes })
  } catch (err) {
    sendError(res, err)
  }
})

router.get('/registry/mcp', require('../routes/getMcpRegistry'))
router.put('/registry/mcp/services/:serviceId', require('../routes/putMcpService'))
router.delete('/registry/mcp/services/:serviceId', require('../routes/deleteMcpService'))
router.patch('/registry/mcp/settings', require('../routes/patchMcpSettings'))
router.get('/workspaces/:id/registry/mcp', require('../routes/getMcpRegistry'))
router.put('/workspaces/:id/registry/mcp/services/:serviceId', require('../routes/putMcpService'))
router.delete('/workspaces/:id/registry/mcp/services/:serviceId', require('../routes/deleteMcpService'))
router.patch('/workspaces/:id/registry/mcp/settings', require('../routes/patchMcpSettings'))

router.get('/registry', (req, res) => {
  try {
    res.json({ ...registry.listAllowed(null, listQuery(req)), pluginErrors: registry.pluginErrors(null) })
  } catch (err) {
    sendError(res, err)
  }
})

router.get('/registry/explain', (req, res) => {
  res.json(registry.explain(null, { provider: providerQuery(req) }))
})

// RegExps become { source, flags } so clients can rebuild them.
router.get('/prompt-automations', require('../routes/listPromptAutomations'))
router.put('/prompt-automations/:id', require('../routes/savePromptAutomation'))
router.delete('/prompt-automations/:id', require('../routes/deletePromptAutomation'))
router.get('/prompt-automations/executions', require('../routes/listPromptAutomationExecutions'))

router.get('/prompt-triggers', (_req, res) => {
  res.json({
    triggers: TRIGGERS.map(({ id, label, description, scope, patterns }) => ({
      id,
      label,
      description,
      scope,
      patterns: patterns.map(({ source, flags }) => ({ source, flags })),
    })),
    negativeTriggers: NEGATIVE_TRIGGERS.map(({ id, label, description, scope, patterns = [] }) => ({
      id,
      label,
      description,
      scope,
      patterns: patterns.map(({ source, flags }) => ({ source, flags })),
    })),
  })
})

const promptQuery = (req) => {
  const selected = {}
  for (const name of ['provider', 'model', 'mode', 'workspaceId']) {
    const value = req.query[name]
    if (value === undefined) continue
    if (typeof value !== 'string' || !value.trim()) {
      throw Object.assign(new Error(`${name} must be a non-empty string`), { status: 400 })
    }
    selected[name] = value
  }
  return selected
}

router.get('/prompts', async (req, res) => {
  try {
    const { provider, model, mode, workspaceId } = promptQuery(req)
    const workspace = workspaceId ? await Harness.getWorkspace(workspaceId) : null
    if (workspaceId && !workspace) return res.status(404).json({ error: 'workspace not found' })
    const entries = prompts.list(provider, { model, mode, workspace })
    const modes = new Map(registry.resolve(workspace).modes.map(({ id, label }) => [id, { id, label }]))
    for (const id of prompts.savedModes()) if (!modes.has(id)) modes.set(id, { id, label: id })
    res.json({
      prompts: entries,
      triggerOptions: prompts.triggerOptions(),
      models: prompts.modelScopes(readCatalog()),
      modes: [...modes.values()],
    })
  } catch (err) {
    sendError(res, err)
  }
})

// Model versions replace text across providers; provider selects the preview
// fallback. An optional mode narrows a model edit. Null resets only that scope.
router.put('/prompts/:id', require('../routes/savePrompt'))

router.get('/registry/rules', (_req, res) => {
  res.json(registry.readRules(null))
})

router.put('/registry/rules', (req, res) => {
  try {
    res.json(registry.writeRules(null, (req.body || {}).rules))
  } catch (err) {
    sendError(res, err)
  }
})

router.get('/workspaces/:id/registry', async (req, res) => {
  const workspace = await Harness.getWorkspace(req.params.id)
  if (!workspace) return res.status(404).json({ error: 'workspace not found' })
  try {
    res.json({ ...registry.listAllowed(workspace, listQuery(req)), pluginErrors: registry.pluginErrors(workspace) })
  } catch (err) {
    sendError(res, err)
  }
})

router.get('/workspaces/:id/registry/explain', async (req, res) => {
  const workspace = await Harness.getWorkspace(req.params.id)
  if (!workspace) return res.status(404).json({ error: 'workspace not found' })
  res.json(registry.explain(workspace, { provider: providerQuery(req) }))
})

router.patch('/workspaces/:id/registry/bundled/:name', require('../routes/patchBundledPlugin'))

router.get('/workspaces/:id/registry/rules', async (req, res) => {
  const workspace = await Harness.getWorkspace(req.params.id)
  if (!workspace) return res.status(404).json({ error: 'workspace not found' })
  res.json(registry.readRules(workspace))
})

router.put('/workspaces/:id/registry/rules', async (req, res) => {
  const workspace = await Harness.getWorkspace(req.params.id)
  if (!workspace) return res.status(404).json({ error: 'workspace not found' })
  try {
    res.json(registry.writeRules(workspace, (req.body || {}).rules))
  } catch (err) {
    sendError(res, err)
  }
})

router.get('/workspaces/:id/sessions', async (req, res) => {
  if (!(await Harness.getWorkspace(req.params.id))) {
    return res.status(404).json({ error: 'workspace not found' })
  }
  await sendSessionList(req, res, req.params.id, req.query.fields === 'sidebar' ? 'sidebar' : 'list')
})

router.post('/workspaces/:id/sessions', require('../routes/createWorkspaceSession'))
router.post('/workspaces/:id/ai-archive', require('../routes/aiArchive'))

router.get('/sessions', async (req, res) => {
  await sendSessionList(req, res, req.query.workspaceId, req.query.fields === 'jobs' ? 'jobs' : 'list')
})

router.post('/sessions', require('../routes/createSession'))

// Archiving only changes list visibility; runs and logs remain available.
// Name is optional and can be added later; an empty name clears it.
// Pinning is list metadata and does not change session contents.
router.patch('/sessions/:id', (req, res) => {
  const body = req.body || {}
  const hasArchived = Object.prototype.hasOwnProperty.call(body, 'archived')
  const hasName = Object.prototype.hasOwnProperty.call(body, 'name')
  const hasPinned = Object.prototype.hasOwnProperty.call(body, 'pinned')
  const composerStarted = body.composerStarted === true
  if (!hasArchived && !hasName && !hasPinned && !composerStarted) {
    return res.status(400).json({ error: 'archived, name, pinned, or composerStarted is required' })
  }
  const patch = {}
  if (hasArchived) {
    if (typeof body.archived !== 'boolean') {
      return res.status(400).json({ error: 'archived must be a boolean' })
    }
    patch.archived = body.archived
    patch.archivedAsEmpty = false
  }
  if (hasPinned) {
    if (typeof body.pinned !== 'boolean') {
      return res.status(400).json({ error: 'pinned must be a boolean' })
    }
    patch.pinned = body.pinned
  }
  if (hasName) {
    if (typeof body.name !== 'string') {
      return res.status(400).json({ error: 'name must be a string' })
    }
    const name = body.name.trim()
    if (name.length > 120) {
      return res.status(400).json({ error: 'name must be at most 120 characters' })
    }
    patch.name = name || null
    patch.autoNamePending = false
    patch.autoNameKey = null
  }
  const current = sessionStore.loadSession(req.params.id, config.writeDir)
  if (!current) {
    return res.status(404).json({ error: 'session not found' })
  }
  if (composerStarted) {
    patch.composerStarted = true
    if (!hasArchived && current.archivedAsEmpty) {
      patch.archived = false
      patch.archivedAsEmpty = false
    }
  }
  const session = sessionStore.updateSession(req.params.id, patch, config.writeDir)
  res.json({ session })
})

// Replace a provisional title or fill a legacy unnamed session.
router.post('/sessions/:id/auto-name', (req, res) => {
  const { result } = req.body || {}
  if (typeof result !== 'string') return res.status(400).json({ error: 'result must be a string' })
  const name = result.trim()
  if (!name) return res.status(400).json({ error: 'result is empty' })
  if (name.length > 120) return res.status(400).json({ error: 'result must be at most 120 characters' })
  const session = sessionStore.loadSession(req.params.id, config.writeDir)
  if (!session) return res.status(404).json({ error: 'session not found' })
  const key = req.body.key ?? session.id
  if (key !== (session.autoNameKey ?? session.id) || !(session.autoNamePending ?? (session.name == null))) {
    return res.json({ session, applied: false })
  }
  res.json({ session: sessionStore.updateSession(req.params.id, { name, autoNamePending: false }, config.writeDir), applied: true })
})

router.post('/sessions/:id/recover-usage', async (req, res) => {
  if (!sessionStore.loadSession(req.params.id, config.writeDir)) return res.status(404).json({ error: 'session not found' })
  try {
    res.json(await require('../store/cursorUsageRecovery').recoverMissingUsage(req.params.id))
  } catch (err) { sendError(res, err) }
})

router.get('/sessions/:id', async (req, res) => {
  const status = await Harness.status(req.params.id)
  if (!status) return res.status(404).json({ error: 'session not found' })
  res.json(status)
})

router.post('/sessions/:id/images', (req, res) => {
  try {
    if (!req.is('application/json')) return res.status(415).json({ error: 'application/json is required' })
    res.status(201).json({ image: imageStore.storeImage(req.params.id, req.body, config.writeDir) })
  } catch (err) { sendError(res, err) }
})

router.get('/sessions/:id/images/:imageId', (req, res) => {
  try {
    const { image, bytes } = imageStore.readImage(req.params.id, req.params.imageId, config.writeDir)
    res.set({ 'Content-Type': image.mimeType, 'Content-Length': String(image.size),
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' }).send(bytes)
  } catch (err) { sendError(res, err) }
})

const sendComposerAction = (action) => async (req, res) => {
  try {
    const outcome = await composerActions.execute(req.params.id, action, req.body || {})
    res.status(outcome.status).json(outcome.body)
  } catch (err) {
    sendError(res, err)
  }
}

// Defer all action preparation until after the receipt has been durably saved
// and the HTTP response has been sent. Disconnects never cancel accepted work.
const executeSubmission = async (sessionId, { id, action, ...body }, writeDir) => {
  let terminal
  try {
    const outcome = await composerActions.execute(sessionId, action, body)
    terminal = { status: 'succeeded', result: outcome.body }
  } catch (err) {
    terminal = { status: 'failed', error: err && err.message ? err.message : String(err) }
  }
  try {
    submissionStore.finish(sessionId, id, terminal, writeDir)
  } finally {
    // If persisting the outcome failed, the next receipt read recovers it as
    // uncertain instead of leaving a live-process receipt locked indefinitely.
    submissionStore.release(sessionId, id, writeDir)
  }
}

router.post('/sessions/:id/submissions', (req, res) => {
  const sessionId = req.params.id
  const writeDir = config.writeDir
  try {
    if (!sessionStore.loadSession(sessionId, writeDir)) return res.status(404).json({ error: 'session not found' })
    const { submission, created, payload } = submissionStore.receive(sessionId, req.body, writeDir)
    if (created) {
      setImmediate(() => {
        executeSubmission(sessionId, { id: submission.id, ...payload }, writeDir).catch(err => {
          process.stderr.write(`submission ${submission.id}: ${err.message || String(err)}\n`)
        })
      })
    }
    res.status(202).json({ submission })
  } catch (err) { sendError(res, err) }
})

router.get('/sessions/:id/submissions/:submissionId', (req, res) => {
  try {
    if (!sessionStore.loadSession(req.params.id, config.writeDir)) return res.status(404).json({ error: 'session not found' })
    const submission = submissionStore.get(req.params.id, req.params.submissionId, config.writeDir)
    if (!submission) return res.status(404).json({ error: 'submission not found' })
    res.json({ submission })
  } catch (err) { sendError(res, err) }
})

router.post('/sessions/:id/commands', sendComposerAction('commands'))
router.post('/sessions/:id/plan', sendComposerAction('plan'))
router.post('/sessions/:id/run', sendComposerAction('run'))
router.post('/sessions/:id/decompose', sendComposerAction('decompose'))

router.post('/sessions/:id/resume', sendComposerAction('resume'))

router.post('/sessions/:id/pause', (req, res) => {
  res.json(Harness.pause(req.params.id))
})

router.post('/sessions/:id/stop', (req, res) => {
  res.json(Harness.stop(req.params.id))
})

router.post('/sessions/:id/steer', sendComposerAction('steer'))
router.post('/sessions/:id/queue', sendComposerAction('queue'))

router.post('/sessions/:id/queue/:messageId/send', async (req, res) => {
  try {
    res.status(202).json(await Harness.sendQueuedMessage(req.params.id, req.params.messageId))
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message })
  }
})

router.delete('/sessions/:id/queue/:messageId', (req, res) => {
  try {
    Harness.cancelQueuedMessage(req.params.id, req.params.messageId)
    res.status(204).end()
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message })
  }
})

// Only free text is spellchecked and rewritten; secrets, an answer that picks an
// offered option, or any answer to an options-only question must reach the store unchanged.
const AUTOMATION_ONLY_ANSWER = Symbol('automation-only-answer')
const correctAnswer = async (sessionId, qid, answer) => {
  if (typeof answer !== 'string') return answer
  const question = questionStore.loadQuestion(sessionId, qid, config.writeDir)
  if (!question || question.status !== 'pending' || question.secret || question.allowFreeText === false || question.options.includes(answer)) return answer
  const automations = require('../store/promptAutomations')
  const prepared = automations.prepare(sessionId, require('../prompt/provenance').userPrompt(answer), config.writeDir)
  if (question.runId) automations.replayStart(prepared.prompt.promptAutomationId, sessionId, question.runId, config.writeDir)
  if (prepared.stripped && !prepared.prompt.text.trim()) return { [AUTOMATION_ONLY_ANSWER]: true,
    automation: { id: prepared.prompt.promptAutomationId, sessionId, runId: question.runId,
      status: prepared.prompt.promptAutomationId ? 'scheduled' : 'skipped' } }
  const corrected = await correctText(prepared.prompt.text, { first: false })
  const session = sessionStore.loadSession(sessionId, config.writeDir)
  const run = question.runId ? sessionStore.loadRun(sessionId, question.runId, config.writeDir) : null
  return rewritePrompt(corrected, {
    tokenOnly: true,
    triggerText: answer,
    cwd: workspaceStore.resolveSessionCwd(session, config.writeDir),
    first: false,
    provider: session?.provider,
    ...sessionContext(session, run?.mode ?? session?.mode),
  })
}

router.post('/sessions/:id/questions/:qid/answer', async (req, res) => {
  const { answer } = req.body || {}
  if (answer === undefined) return res.status(400).json({ error: 'answer is required' })
  const corrected = await correctAnswer(req.params.id, req.params.qid, answer)
  if (corrected?.[AUTOMATION_ONLY_ANSWER]) return res.json({ automation: corrected.automation })
  try {
    res.json({ answer: Harness.answer(req.params.id, req.params.qid, corrected) })
  } catch (err) {
    res.status(400).json({ error: err.message })
  }
})

router.get('/sessions/:id/runs', async (req, res) => {
  const inherited = readForkHistory(req.params.id, config.writeDir)
  const runs = await sessionStore.listRunsAsync(req.params.id, config.writeDir)
  res.json({ runs: [...(inherited?.runs || []), ...runs] })
})

router.get('/sessions/:id/runs/:runId/plan', async (req, res) => {
  const file = paths.planFile(req.params.id, req.params.runId, config.writeDir)
  try {
    const text = await fs.promises.readFile(file, 'utf8')
    res.type('text/markdown').send(text)
  } catch {
    res.status(404).json({ error: 'plan not found' })
  }
})

router.get('/sessions/:id/log', async (req, res) => {
  if (!(await sessionStore.loadSessionAsync(req.params.id, config.writeDir))) {
    return res.status(404).json({ error: 'session not found' })
  }
  const file = paths.daemonLog(req.params.id, config.writeDir)
  try {
    const text = await fs.promises.readFile(file, 'utf8')
    res.type('text/plain').send(text)
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    res.type('text/plain').send('')
  }
})

// Headers are already sent once streaming starts, so failures just end it.
router.get('/sessions/:id/events', (req, res) => {
  streamSession(req, res, req.params.id).catch(() => res.end())
})

router.get('/ui', (_req, res) => {
  res.json({ settings: uiSettings.getUiSettings(config.writeDir) })
})

router.patch('/ui', (req, res) => {
  const body = req.body || {}
  try {
    res.json({
      settings: uiSettings.updateUiSettings(body, config.writeDir),
    })
  } catch (err) {
    const message = err && err.message ? err.message : String(err)
    res.status(err.status || 400).json({ error: message })
  }
})

router.get('/config', require('../routes/config'))

module.exports = router
