const config = require('../config')

// All registry access is deferred: loading a plugin may itself import this host.
const registry = () => require('../registry')
const instances = new Map()
const constructing = new Set()
let lifecycleActive = false

const inspectWorkspace = (workspaceId) => {
  const workspace = require('../store/workspaceStore').loadWorkspace(workspaceId, config.writeDir)
  if (!workspace) throw Object.assign(new Error(`workspace not found: ${workspaceId}`), { status: 404 })
  return workspace
}

const runtimeKey = (entry, workspace) => JSON.stringify([
  entry.scope, entry.file || entry.source, entry.id, entry.scope === 'bundled' ? null : workspace?.id || null,
])

const createHost = (entry) => {
  const descriptor = registry().turnDescriptor(entry)
  const assertMode = (workspaceId, saved, provider) => {
    const current = registry().requireMode(inspectWorkspace(workspaceId), entry.id, { provider })
    if (runtimeKey(current) !== runtimeKey(entry) || !current.createRuntime) {
      throw Object.assign(new Error(`runtime registration changed for ${entry.id}`), { status: 409 })
    }
    registry().assertCompatiblePlugin(descriptor, current)
    registry().assertCompatiblePlugin(saved, current)
    if (saved && saved.id !== current.id) throw Object.assign(new Error('saved runtime mode does not match'), { status: 409 })
    return registry().turnDescriptor(current)
  }
  return {
    writeDir: config.writeDir,
    mode: entry.id,
    descriptor,
    workspaces: {
      list: () => require('../store/workspaceStore').listWorkspaces(config.writeDir),
      inspect: inspectWorkspace,
    },
    api: (workspaceId, sourceSessionId) => {
      assertMode(workspaceId)
      const workspace = inspectWorkspace(workspaceId)
      const api = registry().makeHarnessApi(workspace)
      const source = sourceSessionId ? api.sessions.inspect(sourceSessionId) : undefined
      if (source) assertMode(workspaceId, null, source.provider)
      return source ? registry().makeHarnessApi(workspace, source) : api
    },
    assertMode,
    log: (message) => process.stdout.write(`[${new Date().toISOString()}] [runtime:${entry.id}] ${message}\n`),
  }
}

const activate = (record) => {
  if (!lifecycleActive || record.started) return
  // Recovery can resolve this runtime again while startup is on the stack.
  record.started = true
  try {
    const stop = record.runtime.startLifecycle?.()
    if (stop !== undefined && typeof stop !== 'function') throw new Error('runtime.startLifecycle must return a stop function or undefined')
    record.stop = stop
  } catch (error) {
    record.started = false
    throw error
  }
}

const instantiate = (entry, workspace) => {
  // Process-wide factories discovered without a workspace have no scoped
  // API to capture. A factory produced by getModes(api) can retain that API.
  const key = runtimeKey(entry, workspace)
  const previous = instances.get(key) || instances.get(runtimeKey(entry))
  if (previous) {
    registry().assertCompatiblePlugin(previous.descriptor, entry)
    activate(previous)
    return previous.runtime
  }
  if (constructing.has(key)) throw new Error(`Circular runtime creation for ${entry.id}`)
  const host = createHost(entry)
  let runtime
  constructing.add(key)
  try { runtime = entry.createRuntime(host) }
  finally { constructing.delete(key) }
  const { record: plainRecord } = require('../sdk')
  plainRecord(runtime, 'plugin runtime')
  for (const name of Object.keys(runtime)) {
    if (!['launch', 'startLifecycle', 'operations'].includes(name)) throw new Error(`unknown runtime field: ${name}`)
  }
  for (const name of ['launch', 'startLifecycle']) {
    if (runtime[name] !== undefined && typeof runtime[name] !== 'function') throw new Error(`runtime.${name} must be a function`)
  }
  if (runtime.operations !== undefined) {
    plainRecord(runtime.operations, 'runtime.operations')
    for (const operation of Object.values(runtime.operations)) {
      if (typeof operation !== 'function') throw new Error('runtime operations must be functions')
    }
  }
  const record = { runtime, descriptor: host.descriptor, started: false, stop: null }
  instances.set(key, record)
  try { activate(record) }
  catch (error) {
    instances.delete(key)
    throw error
  }
  return runtime
}

// Callers resolve on every operation, so policy and version checks are not cached.
const resolveRuntime = (workspace, mode, { saved, provider } = {}) => {
  const entry = registry().requireMode(workspace, mode, { provider })
  registry().assertCompatiblePlugin(saved, entry)
  if (saved && saved.id !== entry.id) throw Object.assign(new Error('saved runtime mode does not match'), { status: 409 })
  if (!entry.createRuntime) throw Object.assign(new Error(`${mode} does not provide a runtime`), { status: 400 })
  return instantiate(entry, workspace)
}

const invoke = (workspace, mode, operation, input, options = {}) => {
  const runtime = resolveRuntime(workspace, mode, options)
  const handler = Object.hasOwn(runtime.operations || {}, operation) ? runtime.operations[operation] : null
  if (!handler) throw Object.assign(new Error(`unknown ${mode} runtime operation: ${operation}`), { status: 400 })
  const api = registry().makeHarnessApi(workspace, undefined, options.provider)
  return handler.call(runtime.operations, { workspace, mode, api }, input)
}

// Resolve the workspace independently of any operation payload.
const invokeInWorkspace = (workspaceId, mode, operation, input, options) => {
  if (typeof workspaceId !== 'string' || !/^w_[a-zA-Z0-9]+$/.test(workspaceId)) {
    throw Object.assign(new Error('workspaceId must be an existing workspace id'), { status: 400 })
  }
  const workspace = inspectWorkspace(workspaceId)
  if (workspace.deleted || workspace.id !== workspaceId) throw Object.assign(new Error('Workspace not found'), { status: 404 })
  return invoke(workspace, mode, operation, input, options)
}

const startLifecycle = () => {
  if (lifecycleActive) throw new Error('plugin runtime lifecycle is already started')
  lifecycleActive = true
  const workspaces = require('../store/workspaceStore').listWorkspaces(config.writeDir)
  for (const workspace of [null, ...workspaces]) {
    const resolved = registry().resolve(workspace)
    for (const entry of resolved.modes) {
      if (!entry.createRuntime) continue
      if (workspace && registry().decide(resolved, { kind: 'mode', id: entry.id }).effect === 'deny') continue
      try { instantiate(entry, workspace) }
      catch (error) { process.stderr.write(`Plugin runtime ${entry.id}: ${error.message}\n`) }
    }
  }
  let stopping
  return () => {
    if (stopping) return stopping
    lifecycleActive = false
    stopping = (async () => {
      const pending = []
      for (const record of [...instances.values()].reverse()) {
        if (!record.started) continue
        record.started = false
        if (record.stop) pending.push(Promise.resolve().then(record.stop))
        record.stop = null
      }
      const outcomes = await Promise.allSettled(pending)
      instances.clear()
      const failures = outcomes.filter(outcome => outcome.status === 'rejected').map(outcome => outcome.reason)
      if (failures.length) throw new AggregateError(failures, 'Plugin runtime shutdown failed')
    })()
    return stopping
  }
}

module.exports = { resolveRuntime, invoke, invokeInWorkspace, startLifecycle }
