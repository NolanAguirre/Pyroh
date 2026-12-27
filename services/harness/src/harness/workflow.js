const path = require('node:path')
const paths = require('../store/paths')
const { waitForChange } = require('./lifecycleWait')
const config = require('../config')
const store = require('../store/sessionStore')
const registry = require('../registry')
const eventLog = require('../store/eventLog')
const { resolveModelSetting } = require('../store/modelSettings')
const { workspaceIdPattern } = require('./operationValidation')
const workspaceStore = require('../store/workspaceStore')

const executionWorkspace = (parent, workspaceId, delegation) => {
  const caller = registry.sessionWorkspace(parent)
  if (!caller || caller.deleted) throw new Error('Workflow workspace unavailable')
  registry.assertBundledPluginEnabled(caller, parent.workflowPlugin?.id || parent.mode)
  if (workspaceId === undefined) return caller
  if (typeof workspaceId !== 'string' || !workspaceIdPattern.test(workspaceId)) throw new Error('Invalid workspaceId')
  if (!delegation.canSelectWorkspace(parent)) throw new Error('Workspace selection is unavailable for this workflow')
  const workspace = workspaceStore.loadWorkspace(workspaceId, config.writeDir)
  if (workspace?.id !== workspaceId || !delegation.eligibleWorkspace(workspace)) throw new Error('Workspace not found or unavailable')
  return workspace
}

const restrictTarget = (parent, resolved, delegation) => {
  const restriction = delegation.providerRestriction(parent)
  if (!restriction) return
  if (resolved.provider !== parent.provider) throw new Error(restriction)
  if (parent.provider === 'codex') {
    const { sandbox = 'danger-full-access', approvalPolicy } = parent.codex
    const ranks = ['read-only', 'workspace-write', 'danger-full-access']
    if (ranks.indexOf(sandbox) < ranks.indexOf(resolved.codex?.sandbox || 'danger-full-access')) resolved.codex.sandbox = sandbox
    if (approvalPolicy === 'on-request') resolved.codex.approvalPolicy = approvalPolicy
  }
  if (parent.provider === 'claude') resolved.claude.permissionMode = parent.claude.permissionMode
}

// Workflow steps are ordinary sessions. The controller owns their prompts and
// sequencing; their daemons own the same turn lifecycle as ask, plan and execute.
const runWorkflowTurn = async ({ parent, parentRunId, workspaceId, mode, modelSetting, target, prompt, promptProvenance, name, workflow, outputSchema, signal, onPrepared }) => {
  const writeDir = config.writeDir
  const delegation = require('./delegation')
  const Harness = require('./Harness')
  if (signal?.aborted) return { status: 'cancelled' }
  const workspace = executionWorkspace(parent, workspaceId, delegation)
  // Model settings and native provider support depend on the base. Authorize
  // the logical mode once the effective provider is known.
  const definition = registry.RESERVED_MODES.has(mode)
    ? registry.builtinMode(mode) : registry.resolve(workspace).modes.find(entry => entry.id === mode)
  if (!definition) throw new Error(`unknown run mode: ${mode}`)
  const resolved = resolveModelSetting(modelSetting ?? definition.modelSetting, {
    workspace, parent, explicit: target || parent.workflowTarget || {}, mode: definition.base,
  })
  const entry = Harness.childTurnMode(workspace, mode, resolved.provider, definition)
  if (entry.kind === 'plugin' || workspaceId !== undefined) {
    if (!delegation.workflowAllowed(parent.id, parentRunId) || parent.internalRole || delegation.isEpicTicket(parent)) {
      throw new Error('Child turns require an active workflow controller')
    }
    restrictTarget(parent, resolved, delegation)
  }
  const created = store.createSession({
    workspaceId: workspace.id,
    ...resolved,
  }, writeDir)
  const session = store.updateSession(created.id, {
    mode, name, workflow, childKind: 'workflow', delegationMode: entry.base,
    parentSessionId: parent.id, parentRunId,
    ...(workspace.id !== parent.workspaceId ? { parentWorkspaceId: parent.workspaceId } : {}),
    rootSessionId: parent.rootSessionId || parent.id,
    archived: Boolean(store.loadSession(parent.id, writeDir)?.archived),
  }, writeDir)
  const controller = store.loadRun(parent.id, parentRunId, writeDir)
  store.updateRun(parent.id, parentRunId, { workflowChildren: [...(controller.workflowChildren || []), session.id] }, writeDir)
  let launched
  try {
    const input = {
      prompt, promptProvenance: { ...(promptProvenance || { sections: [{ kind: 'context', label: 'Workflow prompt', text: prompt }] }), messageType: 'agent' },
    }
    const turn = entry.kind === 'plugin' ? await Harness.prepareChildTurn(session, entry, input) : input
    if (signal?.aborted || !delegation.workflowAllowed(parent.id, parentRunId)) {
      store.updateSession(session.id, { status: 'stopped' }, writeDir)
      return { status: 'cancelled', childSessionId: session.id }
    }
    if (turn.plugin) {
      const live = delegation.preparedSession(session)
      const caller = store.loadSession(parent.id, writeDir)
      const current = executionWorkspace(caller, workspaceId, delegation)
      if (current.id !== live.workspaceId) throw new Error('Child workspace changed during preparation')
      Harness.childTurnMode(current, mode, live.provider, entry)
    }
    launched = Harness.spawnRun(session.id, mode === 'plan' ? 'plan' : 'run', {
      mode, ...turn,
      onPrepared: (run) => {
        if (outputSchema) store.updateRun(session.id, run.id, { outputSchema }, writeDir)
        onPrepared?.(session, run)
      },
    })
  } catch (err) {
    store.updateSession(session.id, { status: 'error', lastError: { message: err.message, at: Date.now() } }, writeDir)
    throw err
  }
  eventLog.append(parent.id, { type: 'workflow_child', runId: parentRunId,
    childSessionId: session.id, childRunId: launched.id, mode, name, workflow }, writeDir)

  let stoppedAt
  return waitForChange({
    files: [paths.sessionFile(session.id, writeDir), paths.daemonPid(session.id, writeDir)],
    optional: [path.join(paths.sessionDir(session.id, writeDir), 'delegation')],
    directories: [paths.runsDir(session.id, writeDir)],
    signal,
  }, async retry => {
    if (signal?.aborted && !stoppedAt) {
      stoppedAt = Date.now()
      Harness.stop(session.id)
    }
    const state = await Harness.status(session.id)
    if (!state) throw new Error(`workflow session disappeared: ${session.id}`)
    if (signal?.aborted && !stoppedAt) return
    if (stoppedAt && state.daemonPid) {
      if (Date.now() >= stoppedAt + 10000) {
        require('./process').signal(-state.daemonPid, 'SIGKILL')
        retry(Date.now() + 500)
      } else retry(stoppedAt + 10000)
    }
    const last = state.runs.at(-1)
    if (state.daemonAlive || !last?.endedAt) return
    if (!signal?.aborted && delegation.hasPendingChildren(session.id)) return
    return {
      ...last,
      status: signal?.aborted ? 'cancelled' : last.status,
      childSessionId: session.id,
      childRunId: last.id,
      usage: null,
    }
  })
}

module.exports = { runWorkflowTurn }
