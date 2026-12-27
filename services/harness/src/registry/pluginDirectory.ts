import { AsyncLocalStorage } from 'node:async_hooks'
import type { HarnessApi, PluginDirectory, PluginInfo, Workspace } from '../sdk'
import { validationError } from '../sdk'
import type { ModeEntry } from './schema'
import type { PluginSource } from './sources'

export const publication = ({ name, scope, file, exports: definition }: PluginSource) => {
  if (!definition || scope === 'builtin') throw validationError('Expected a loaded plugin')
  const manifest = definition.manifest && Object.freeze({
    id: definition.manifest.id, version: definition.manifest.version, sdkVersion: definition.manifest.sdkVersion,
  })
  const bindings = new Map(Object.entries(definition.publicApi || {}).map(([key, method]) =>
    [key, { mode: method.mode, signature: method.signature, handler: method.handler, receiver: method }] as const))
  const modes: PluginInfo['modes'][number][] = []
  const signatures = () => Array.from(bindings, ([name, { mode, signature }]) => Object.freeze({ name, mode, signature }))
  const methods = signatures()
  const info: PluginInfo = Object.freeze({ id: manifest?.id || name, name, scope, manifest, modes, methods })

  // Fill the original arrays so even destructured references from getModes see
  // the final owners. Never use exposed metadata to authorize a call.
  const finish = (entries: ModeEntry[]) => {
    const owned = entries.filter(entry => entry.scope === scope && entry.file === file && entry.source === name)
    for (const [key, binding] of bindings) {
      if (!owned.some(entry => entry.id === binding.mode)) bindings.delete(key)
    }
    modes.splice(0, modes.length, ...owned.map(({ id, base }) => Object.freeze({ id, base })))
    methods.splice(0, methods.length, ...signatures())
    Object.freeze(modes)
    Object.freeze(methods)
  }
  return { info, bindings, finish }
}
type Publication = ReturnType<typeof publication>
type Registration = { workspace: Workspace | null, plugins?: Publication[] }
const registration = new AsyncLocalStorage<Registration>()
const calls = new AsyncLocalStorage<readonly { key: string, provider?: string }[]>()

// Synchronous registration can reach a second, independently constructed API.
// Expire the scope before any deferred callback can run.
export const registering = <T>(workspace: Workspace | null, run: (plugins: Publication[]) => T): T => {
  if (registration.getStore()?.plugins) throw validationError('Recursive plugin registration')
  const plugins: Publication[] = []
  const current: Registration = { workspace, plugins }
  try { return registration.run(current, run, plugins) }
  finally { delete current.plugins }
}

const lookup = (plugins: Publication[], key: string) => {
  if (typeof key !== 'string' || !key) throw validationError('Expected a plugin ID or source name')
  return plugins.find(plugin => plugin.info.manifest?.id === key) ||
    plugins.slice().reverse().find(plugin => plugin.info.name === key)
}

interface DirectoryResolution {
  workspace: Workspace
  plugins: Publication[]
  requireMode: (mode: string, provider?: string) => ModeEntry
}

export const createDirectory = (workspaceId: string, api: () => HarnessApi, provider: string | undefined,
  resolve: () => DirectoryResolution): PluginDirectory => {
  const read = () => {
    const current = registration.getStore()
    if (!current?.plugins) return resolve().plugins
    if (current.workspace?.id !== workspaceId) throw validationError('Plugin registration belongs to another workspace')
    return current.plugins
  }
  return {
    list: () => read().map(plugin => plugin.info),
    get: key => lookup(read(), key)?.info || null,
    call: (key, name, input) => {
      if (registration.getStore()?.plugins) throw validationError('Cannot call a plugin during registration')
      const current = resolve()
      const plugin = lookup(current.plugins, key)
      if (!plugin) throw validationError(`Unknown plugin: ${key}`)
      const method = plugin.bindings.get(name)
      if (!method) throw validationError(`Unknown public method: ${key}.${name}`)
      const stack = calls.getStore() || []
      const callKey = JSON.stringify([workspaceId, plugin.info.scope, plugin.info.id, name])
      if (stack.some(call => call.key === callKey)) throw validationError(`Circular plugin call: ${key}.${name}`)
      const caller = provider || stack.at(-1)?.provider
      return calls.run([...stack, { key: callKey, provider: caller }], () => {
        current.requireMode(method.mode, caller)
        return Reflect.apply(method.handler, method.receiver, [{ workspace: current.workspace, mode: method.mode, api: api() }, input])
      })
    },
  }
}
