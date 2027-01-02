const fs = require('node:fs')
const path = require('node:path')
const config = require('./config')
const registry = require('../../harness/src/registry')
const { invalid } = require('../../harness/src/registry/mcpValidation')
const sessions = require('../../harness/src/store/sessionStore')
const delegation = require('../../harness/src/harness/delegation')
const { fileWatcherAccess } = require('../../harness/src/harness/fileWatcherAccess')
const watcher = require('../../harness/src/harness/fileWatcher')
const schemas = require('../../harness/src/harness/fileWatcherSchemas')
const { withActiveTurn } = require('./agentTurn')

const writes = new Set(['file_watcher_create', 'file_watcher_update', 'file_watcher_delete'])
const conditional = new Set(['file_watcher_update', 'file_watcher_delete', 'file_watcher_grep'])
const names = Object.keys(schemas)
const permissions = (context, session) => {
  if (!context.workspaceId || context.workspaceId !== session?.workspaceId || context.toolScope ||
      context.epicPreparation) return null
  const workspace = registry.sessionWorkspace(session)
  if (!delegation.eligibleWorkspace(workspace) || workspace.id !== context.workspaceId) return null
  const run = sessions.loadRun(context.sessionId, context.runId, config.writeDir)
  if (run?.status !== 'running' || run.endedAt) return null
  let baseMode
  try { baseMode = registry.turnMode(run.mode, run.plugin, workspace)?.base }
  catch { return null }
  if (!baseMode || baseMode !== context.baseMode) return null
  const access = fileWatcherAccess(session, baseMode)
  return access === 'none' ? null : { cwd: workspace.cwd, writable: access === 'write' }
}

const available = (context, session) => {
  const rights = permissions(context, session)
  return rights ? names.filter(name => rights.writable || !writes.has(name)) : []
}

// A new watch can precede its file. Resolve both directories and reject a
// symlink in the last component, as the watcher itself requires regular files.
const inWorkspace = (root, watch) => {
  const contains = dir => {
    const relative = path.relative(root, fs.realpathSync.native(dir))
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
  }
  try {
    if (!path.isAbsolute(watch.path) || path.resolve(watch.path) !== watch.path ||
        !contains(path.dirname(watch.path)) || (watch.cwd && (!path.isAbsolute(watch.cwd) || !contains(watch.cwd)))) return false
    const file = fs.lstatSync(watch.path, { throwIfNoEntry: false })
    return !file || file.isFile()
  } catch {
    return false
  }
}

const invoke = (context, name, args, authenticate, requestSignal) => {
  const { sessionId, runId, workspaceId } = context
  const initial = permissions(context, sessions.loadSession(sessionId, config.writeDir))
  if (!initial) throw invalid('File watcher access denied', 403)
  const root = fs.realpathSync.native(initial.cwd)
  const assertActive = () => {
    const live = authenticate()
    const rights = permissions(live, sessions.loadSession(sessionId, config.writeDir))
    if (live.sessionId !== sessionId || live.runId !== runId || live.workspaceId !== workspaceId ||
        !rights || (writes.has(name) && !rights.writable) || fs.realpathSync.native(rights.cwd) !== root) {
      throw invalid('File watcher access changed', 403)
    }
  }
  const check = watch => {
    if (!inWorkspace(root, watch)) throw invalid('Watch file and working directory must be in this workspace', 403)
  }
  return withActiveTurn(context, assertActive, async signal => {
    const read = async () => {
      const saved = await watcher.call('file_watcher_get', { id: args.id }, signal)
      signal.throwIfAborted()
      assertActive()
      if (saved.id !== args.id) throw invalid('File watcher returned a different watch', 502)
      check(saved)
      return saved
    }
    if (name === 'file_watcher_get') return read()
    const saved = conditional.has(name) ? await read() : null
    if (saved && (!Number.isSafeInteger(saved.revision) || saved.revision < 1)) {
      throw invalid('File watcher returned an invalid revision', 502)
    }
    if (name === 'file_watcher_update') check({ ...saved, ...args })
    if (name === 'file_watcher_create') check(args)
    const dispatch = () => {
      assertActive()
      signal.throwIfAborted()
      // Bind the operation to the exact configuration checked for workspace access.
      const headers = saved ? { 'If-Match': `"${saved.revision}"` } : undefined
      return watcher.call(name, args, { signal, headers })
    }
    const result = await (writes.has(name) ? delegation.withDeliveryLock(sessionId, dispatch) : dispatch())
    signal.throwIfAborted()
    assertActive()
    if (name === 'file_watcher_list') return { ...result, items: result.items.filter(item => inWorkspace(root, item)) }
    // The UI can change the watched path while the service scans the file.
    if (name === 'file_watcher_grep') {
      const current = await read()
      if (current.revision !== saved.revision || current.path !== saved.path) {
        throw invalid('Watch changed during the search. Retry with its current configuration.', 409)
      }
    }
    if (name === 'file_watcher_create' || name === 'file_watcher_update') check(result)
    return result
  }, requestSignal)
}

module.exports = { available, invoke, names }
