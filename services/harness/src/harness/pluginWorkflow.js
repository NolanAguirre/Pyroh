const config = require('../config')
const store = require('../store/sessionStore')
const registry = require('../registry')
const { normalizeRunOptions } = require('../sdk')

const context = (session, mode, resume, api) => {
  const input = session.workflowInput || {}
  return {
    workspace: api.workspace,
    session,
    sourceSession: session,
    runId: null,
    mode,
    resume,
    prompt: input.prompt || '',
    promptProvenance: input.promptProvenance || null,
    options: input.options || {},
  }
}

// Shared by API launch and foreground CLI launch. Caller holds the session lock.
const prepare = (session, entry, { resume = false, prompt, promptProvenance, ...target } = {}) => {
  const workflow = require('./pipelineDaemon').workflowFor(entry)
  const workspace = registry.sessionWorkspace(session)
  if (!workspace) throw Object.assign(new Error(`${entry.id}: workflows need a workspace`), { status: 400 })
  if (resume) registry.assertCompatiblePlugin(session.workflowPlugin, entry)
  const options = normalizeRunOptions({ ...target, mode: entry.id, ...(prompt !== undefined ? { prompt } : {}),
    ...(promptProvenance ? { promptProvenance } : {}) })
  const input = resume ? session.workflowInput || {} : {
    prompt: prompt || '', promptProvenance: promptProvenance || null, options,
  }
  const current = store.updateSession(session.id, {
    workflowInput: input,
    ...(!resume ? { workflowState: {}, workflowTarget: require('../store/modelSettings').targetOptions(target) } : {}),
  }, config.writeDir)
  const api = registry.makeHarnessApi(workspace, current)
  const result = workflow.prepare?.(context(current, entry.id, resume, api), api)
  if (result && typeof result.then === 'function') throw new Error('workflow.prepare must be synchronous')
  const prepared = store.loadSession(session.id, config.writeDir)
  if (!resume && !entry.promptOptional && !prepared.workflowInput?.prompt?.trim()) {
    throw Object.assign(new Error('prompt is required'), { status: 400 })
  }
  store.updateSession(session.id, {
    mode: entry.id, workflowPlugin: registry.turnDescriptor(entry), workflowPending: true,
  }, config.writeDir)
}

module.exports = { context, prepare }
