const config = require('../config')
const workspaces = require('../store/workspaceStore')
const store = require('../store/visionModeStore')
const { savedMode } = require('../plugins/vision/savedMode')

// Native HTTP compatibility only. Runtime lookup stays lazy during registry loading.
const invoke = (...args) => require('../harness/pluginRuntime').invoke(...args)
const workspaceFor = (workspaceId) => {
  if (typeof workspaceId !== 'string' || !/^w_[a-zA-Z0-9]+$/.test(workspaceId)) throw store.fail('workspaceId must be an existing workspace id')
  const workspace = workspaces.loadWorkspace(workspaceId, config.writeDir)
  if (!workspace || workspace.deleted) throw store.fail('Workspace not found', 404)
  return workspace
}
const forRun = (run, operation, input) => invoke(workspaceFor(run.workspaceId), run.mode || 'vision', operation, input, {
  saved: savedMode(run), provider: run.implementer?.provider,
})
const start = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw store.fail('vision mode request must be an object')
  const workspace = workspaceFor(body.workspaceId)
  const mode = body.mode === undefined ? 'vision' : body.mode
  if (typeof mode !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(mode)) throw store.fail('mode must be a mode id')
  return invoke(workspace, mode, 'start', body)
}
const get = (id) => {
  const run = store.read(id)
  return run ? forRun(run, 'get', { id }) : null
}
const list = (workspaceId) => {
  if (workspaceId) workspaceFor(workspaceId)
  const records = workspaceId ? store.forWorkspace(workspaceId).list() : store.listIds().map(store.read).filter(Boolean)
  const groups = new Map(records.map(run => [JSON.stringify([run.workspaceId, run.mode || 'vision']), run]))
  return [...groups.values()].flatMap(run => {
    try { return forRun(run, 'list', {}) }
    catch (error) {
      if (!workspaceId && error.code === 'PLUGIN_DISABLED') return []
      throw error
    }
  })
    .sort(store.activeFirst).slice(0, 50)
}
const stop = (id) => {
  const run = store.read(id)
  if (!run) throw store.fail('Vision mode run not found', 404)
  return forRun(run, 'stop', { id })
}
const answer = (id, body) => {
  const run = store.read(id)
  if (!run) throw store.fail('Vision mode run not found', 404)
  return forRun(run, 'answer', { id, body })
}

const retry = (id, body) => {
  const run = store.read(id)
  if (!run) throw store.fail('Vision mode run not found', 404)
  return forRun(run, 'retry', { id: run.id, body })
}

const resume = (id, body) => {
  const run = store.read(id)
  if (!run || run.workspaceId !== body?.workspaceId) throw store.fail('Vision mode run not found', 404)
  return forRun(run, 'resume', { id: run.id, body })
}

module.exports = { start, get, list, stop, answer, retry, resume }
