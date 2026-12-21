const store = require('../store/councilStore')
const runtime = require('../harness/pluginRuntime')

// Settings predate workspace runs and are shared across the installation.
const configuration = () => runtime.resolveRuntime(null, 'council').operations
const readConfig = () => configuration().readConfig()
const saveConfig = body => configuration().saveConfig(null, body)

// Keep the public routes fixed. Neither the operation nor an internal origin
// can be selected by the request body.
const invoke = (workspaceId, operation, input) => runtime.invokeInWorkspace(workspaceId, 'council', operation, input)
const start = body => invoke(body?.workspaceId, 'start', body)
const history = (workspaceId, offset) => invoke(workspaceId, 'history', { offset })
const forRun = (id, operation, body) => {
  const run = store.read(id)
  if (!run) return null
  return invoke(run.workspaceId, operation, { id: run.id, navigation: true, body })
}
const get = id => forRun(id, 'get')
const retry = (id, body) => {
  const run = forRun(id, 'retry', body)
  if (!run) throw Object.assign(new Error('Council run not found'), { status: 404 })
  return run
}
const stop = id => {
  const run = forRun(id, 'stop')
  if (!run) throw Object.assign(new Error('Council run not found'), { status: 404 })
  return run
}
const list = workspaceId => {
  if (workspaceId) return invoke(workspaceId, 'list')
  const workspaces = new Set(store.listIds().map(id => store.read(id)?.workspaceId).filter(Boolean))
  return [...workspaces].flatMap(id => {
    try { return invoke(id, 'list') }
    catch (error) {
      // Unavailable workspaces must not hide other authorized history.
      if (error.status === 403 || error.status === 404) return []
      throw error
    }
  }).sort((a, b) => b.createdAt - a.createdAt).slice(0, 50)
}

module.exports = { readConfig, saveConfig, start, get, list, stop, retry, history }
