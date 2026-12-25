import fs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { PluginDefinition, Workspace } from '../sdk'
import { validatePlugin } from '../sdk'
import type { Scope } from './schema'

// External plugins cannot use package self-resolution. Always provide the host
// SDK, including imports from helpers loaded later by plugin callbacks.
const sdkURL = pathToFileURL(path.join(__dirname, '..', 'sdk', 'index.js')).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === 'harness/sdk' ? sdkURL : specifier, context)
  },
})

const config: { writeDir: string } = require('../config')
const { disabledBundledPlugins }: { disabledBundledPlugins(workspace?: Workspace | null): string[] } = require('./rules')
const { formatError }: { formatError(error: unknown): string } = require('../store/formatError')
// Keep loading independent from Harness so legacy builtin lookups cannot cycle.
const log = (message: string): void => { process.stdout.write(`[${new Date().toISOString()}] [plugins] ${message}\n`) }
export const PLUGIN_FILE = 'harness.plugin.js'
export const PLUGIN_FILES = ['harness.plugin.ts', PLUGIN_FILE] as const
export const BUNDLED_PLUGINS = ['decompose', 'token-waste', 'memory-extract', 'fork', 'new-chat', 'transfer', 'harness-plugin', 'epic', 'council', 'vision'] as const
export interface PluginSource {
  scope: Scope
  name: string
  disabled?: boolean
  file: string | null
  exports: PluginDefinition | null
  error: string | null
}
export const globalPluginsDir = (): string => path.join(config.writeDir, 'plugins')
export const pluginFile = (cwd?: string | null): string | null => {
  if (!cwd) return null
  const files = PLUGIN_FILES.map(name => path.join(path.resolve(cwd), name)).filter(file => fs.existsSync(file))
  if (files.length > 1) throw new Error(`ambiguous plugin: both ${PLUGIN_FILES.join(' and ')} exist in ${cwd}`)
  return files[0] || null
}
const clearRequireCache = (dir: string): void => {
  const root = `${path.resolve(dir)}${path.sep}`
  for (const key of Object.keys(require.cache)) if (key.startsWith(root)) delete require.cache[key]
}
const failure = (scope: Scope, name: string, file: string | null, error: unknown): PluginSource => {
  const message = formatError(error)
  log(`failed to load ${file || name}: ${message}`)
  return { scope, name, file, exports: null, error: message }
}
export const requirePlugin = (scope: Scope, name: string, file: string): PluginSource => {
  try {
    clearRequireCache(path.dirname(file))
    const loaded: unknown = require(file)
    const value = loaded && typeof loaded === 'object' && 'default' in loaded ? loaded.default : loaded
    return { scope, name, file, exports: validatePlugin(value), error: null }
  } catch (error) { return failure(scope, name, file, error) }
}
const fromDirectory = (scope: Scope, name: string, directory: string): PluginSource | null => {
  try {
    const file = pluginFile(directory)
    return file ? requirePlugin(scope, name, file) : null
  } catch (error) { return failure(scope, name, directory, error) }
}
export const bundledPluginDisabled = (workspace: Workspace | null, name: string): boolean =>
  BUNDLED_PLUGINS.some(plugin => plugin === name) && disabledBundledPlugins(workspace).includes(name)

export const bundledPlugins = (workspace?: Workspace | null, includeDisabled = false): PluginSource[] => {
  const disabled = disabledBundledPlugins(workspace)
  return BUNDLED_PLUGINS.flatMap<PluginSource>(name => {
    const file = path.join(__dirname, '..', 'plugins', name, 'harness.plugin.ts')
    if (!disabled.includes(name)) return [requirePlugin('bundled', name, file)]
    return includeDisabled ? [{ scope: 'bundled', name, file, exports: null, error: null, disabled: true }] : []
  })
}
const globalPlugins = (workspace?: Workspace | null): PluginSource[] => {
  let entries: fs.Dirent[]
  try { entries = fs.readdirSync(globalPluginsDir(), { withFileTypes: true }) }
  catch (error) {
    // An unreadable plugins directory must not take every plugin lookup down.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log(`failed to read ${globalPluginsDir()}: ${formatError(error)}`)
    return []
  }
  let nameMatches: Workspace[] | undefined
  return entries.filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))
    .map(entry => fromDirectory('global', entry.name, path.join(globalPluginsDir(), entry.name)))
    .filter((entry): entry is PluginSource => entry !== null)
    .flatMap(entry => {
      const { workspaceId, workspaceName } = entry.exports || {}
      if (workspaceId !== undefined) return workspaceId === workspace?.id ? [entry] : []
      if (workspaceName === undefined) return [entry]
      if (!workspace || workspace.deleted || workspaceName !== workspace.name) return []
      try {
        // Only scan the workspace store once, and only for a matching name.
        if (!nameMatches) {
          const workspaces: Workspace[] = require('../store/workspaceStore').listWorkspaces(config.writeDir)
          nameMatches = workspaces.filter(candidate => !candidate.deleted && candidate.name === workspaceName)
        }
        if (nameMatches.length > 1) throw new Error(`Multiple workspaces named "${workspaceName}". Set plugin.workspaceId instead.`)
        return nameMatches[0]?.id === workspace.id ? [entry] : []
      } catch (error) { return [failure(entry.scope, entry.name, entry.file, error)] }
    })
}
export const loadPlugins = (workspace?: Workspace | null, { includeDisabled = false } = {}): PluginSource[] => {
  const plugins = [...bundledPlugins(workspace, includeDisabled), ...globalPlugins(workspace)]
  if (workspace) {
    const plugin = fromDirectory('workspace', workspace.name || workspace.id, workspace.cwd)
    if (plugin) plugins.push(plugin)
  }
  return plugins
}
