const fs = require('node:fs')
const path = require('node:path')
const { GIT_EVENTS, validateJson } = require('../sdk')
const config = require('../config')
const { loadPlugins } = require('../registry/sources')
const { loadWorkspace } = require('../store/workspaceStore')
const { errorMessage } = require('../store/formatError')

const resolveWorkspace = (id, root) => {
  if (id === null) return null
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('Invalid workspace id')
  const workspace = loadWorkspace(id, config.writeDir)
  if (workspace?.id !== id) throw new Error(`workspace not found: ${id}`)
  const relative = path.relative(fs.realpathSync(root), fs.realpathSync(workspace.cwd))
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Workspace ${id} is outside the Git repository`)
  }
  return workspace
}

const describeError = (error) => {
  try { return String(errorMessage(error)) || 'Git plugin failed' }
  catch { return 'Git plugin failed' }
}

const prepare = (context) => {
  const workspace = resolveWorkspace(context.workspace, context.root)
  const handlers = new Map()
  // A checkout or pull can replace the plugin on disk during this operation.
  for (const source of loadPlugins(workspace)) {
    if (!source.exports?.git) continue
    const plugin = source.exports.manifest?.id || source.name
    for (const [event, handler] of Object.entries(source.exports.git)) {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push({ plugin, handler })
    }
  }
  const api = workspace && handlers.size ? require('../registry/harnessApi').makeHarnessApi(workspace) : null

  const dispatch = async ({ event, after, output }) => {
    if (!GIT_EVENTS.includes(event)) throw new Error(`Unknown Git event: ${event}`)
    const ctx = { ...context, workspace, event }
    if (after !== undefined) ctx.after = after
    if (output !== undefined) ctx.output = output
    const responses = []
    for (const { plugin, handler } of handlers.get(event) || []) {
      const entry = { plugin, event }
      try {
        const response = await handler(structuredClone(ctx), api)
        if (typeof response?.reject === 'string') throw new Error(response.reject)
        if (response !== undefined) {
          validateJson(response, 'Git plugin response')
          entry.response = structuredClone(response)
        }
      } catch (error) {
        entry.error = describeError(error)
        if (event.startsWith('pre-')) return { error: entry.error }
      }
      responses.push(entry)
    }
    return { responses }
  }

  return { events: [...handlers.keys()], dispatch }
}

let operation
process.on('message', async (message) => {
  try {
    if (message.type === 'prepare' && !operation) {
      operation = prepare(message.context)
      process.send({ events: operation.events })
    } else if (message.type === 'dispatch' && operation) {
      process.send(await operation.dispatch(message))
    } else {
      throw new Error('Expected Git preparation followed by event dispatches')
    }
  } catch (error) {
    if (process.connected) process.send({ error: describeError(error) })
  }
})
process.on('disconnect', () => process.exit(0))
