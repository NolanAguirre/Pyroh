import type { AgentTool, Decision, HarnessApi, ModeSurface, PluginDefinition, RegistryKind, SavedModeDescriptor, Session, Workspace } from '../sdk'
import { MODE_SURFACES, validateSavedDescriptor, validationError } from '../sdk'
import * as builtins from './builtins'
import { modeDefaults, normalizeMode, normalizeModelSettings } from './schema'
import type { ModelSettingDescriptor, ModeEntry, ModeInput, Rule, Scope } from './schema'
export type { ModelSettingDescriptor } from './schema'
import { BUNDLED_PLUGINS, bundledPluginDisabled, bundledPlugins, loadPlugins } from './sources'
import { createDirectory, publication, registering } from './pluginDirectory'
export { bundledPluginDisabled }

const { formatError }: { formatError(error: unknown): string } = require('../store/formatError')
const { describeProviderModes }: { describeProviderModes(base: string, provider?: string): unknown } = require('../agents/providerModes')
const { describeFlags }: { describeFlags(modes: ModeEntry[]): unknown } = require('./flags')
interface RuleSet { scope: Scope; file: string; rules: Rule[]; error: string | null }
const rules: {
  readRules(workspace: Workspace | null): RuleSet
  writeRules(workspace: Workspace | null, rules: unknown): RuleSet
  pickRule(rules: Rule[], kind: RegistryKind, id: string, ctx: { workspace?: string; mode?: string; provider?: string }): Rule | null
} = require('./rules')
const apiModule: {
  log(message: string): void
  sessionWorkspace(session: Session): Workspace | null
  makeHarnessApi(workspace: Workspace, source?: Session, provider?: string): HarnessApi
} = require('./harnessApi')
export const sessionWorkspace = apiModule.sessionWorkspace
export const makeHarnessApi = apiModule.makeHarnessApi
export const readRules = rules.readRules
export const writeRules = rules.writeRules
const log = apiModule.log

const BUILTIN_MODES: ModeEntry[] = builtins.MODES.map(mode => ({ ...modeDefaults(mode), scope: 'builtin', source: 'builtin' }))
export const RESERVED_MODES = new Set(BUILTIN_MODES.map(mode => mode.id))
interface SourceDescription { scope: Scope; name: string; file: string | null; error: string | null; modes: string[]; enabled?: boolean }
interface Policy { scope: Scope; name: string; file: string | null; fn: NonNullable<PluginDefinition['policy']> }
export interface ResolvedRegistry {
  workspace: Workspace | null
  sources: SourceDescription[]
  ruleSets: RuleSet[]
  rules: Rule[]
  policies: Policy[]
  modes: ModeEntry[]
  modelSettings: ModelSettingDescriptor[]
  tools: (builtins.Tool & { scope: Scope; source: string })[]
  panels: (builtins.Panel & { scope: Scope; source: string })[]
}
interface ResolveOptions { harness?: HarnessApi; provider?: string }

// Historical callers use this lookup for saved specialized modes too. Bundled
// definitions are lazy and API-free at declaration time, avoiding a load cycle.
export const builtinMode = (id: string, workspace?: Workspace | null): ModeEntry | null => {
  const primitive = BUILTIN_MODES.find(mode => mode.id === id)
  if (primitive) return primitive
  for (const plugin of bundledPlugins(workspace)) {
    if (!plugin.exports) continue
    try {
      const modes = plugin.exports.getModes?.(undefined as unknown as HarnessApi) || []
      if (!Array.isArray(modes)) throw new Error('getModes() must return an array')
      const seen = new Set<string>()
      const modelSettings = normalizeModelSettings(plugin.exports)
      const entries = modes.map(mode => normalizeMode(mode, { reserved: RESERVED_MODES, seen, modelSettings }))
      const entry = entries.find(mode => mode.id === id)
      if (entry) return { ...entry, manifest: plugin.exports.manifest, scope: 'bundled', source: plugin.name, file: plugin.file }
    } catch (error) { log(`failed to load modes from ${plugin.file}: ${formatError(error)}`) }
  }
  return null
}

// Saved descriptors and queued launches may outlive their registration.
export const assertBundledPluginEnabled = (workspace: Workspace | null, name: string): void => {
  if (bundledPluginDisabled(workspace, name)) {
    throw Object.assign(new Error(`Bundled plugin ${name} is disabled in this workspace`), { status: 403, code: 'PLUGIN_DISABLED' })
  }
}

export const turnMode = (mode: string | ModeInput | null, plugin?: SavedModeDescriptor | null, workspace?: Workspace | null): ModeEntry | null => {
  const id = plugin?.id || (typeof mode === 'string' ? mode : mode?.id)
  if (workspace && id) assertBundledPluginEnabled(workspace, id)
  if (plugin) {
    const descriptor = validateSavedDescriptor(plugin)
    const current = builtinMode(descriptor.id, workspace)
    return modeDefaults({ ...descriptor, kind: descriptor.kind || current?.kind || 'plugin' })
  }
  const entry = typeof mode === 'object' ? mode : builtinMode(mode, workspace)
  return entry ? modeDefaults(entry) : null
}
export const turnDescriptor = (entry: ModeEntry, instructions?: string | null): SavedModeDescriptor => {
  const { instructions: _callback, ...overrides } = entry.turnOverrides || {}
  return validateSavedDescriptor({
    id: entry.id, base: entry.base,
    ...(entry.modelSetting !== undefined ? { modelSetting: entry.modelSetting } : {}),
    kind: entry.kind === 'workflow' ? 'workflow' : 'plugin',
    ...overrides,
    ...(entry.manifest ? { manifest: { ...entry.manifest } } : {}),
    ...(Object.hasOwn(entry.turnOverrides || {}, 'instructions') ? { instructions: instructions == null ? null : String(instructions) } : {}),
  })
}
// Saved code-dependent work must not silently switch to a different plugin.
// Manifestless descriptors retain the legacy compatibility path.
export const assertCompatiblePlugin = (saved: SavedModeDescriptor | null | undefined, entry: ModeEntry): void => {
  if (!saved?.manifest) return
  const { manifest } = validateSavedDescriptor(saved)
  if (!manifest) return
  if (!entry.manifest || manifest?.id !== entry.manifest.id || manifest.version !== entry.manifest.version || manifest.sdkVersion !== entry.manifest.sdkVersion) {
    throw Object.assign(new Error(`mode ${saved.id} requires plugin ${manifest?.id}@${manifest?.version}`), { status: 409 })
  }
}
const collect = (workspace: Workspace | null, { harness, provider }: ResolveOptions) => registering(workspace, plugins => {
  if (harness?.workspace && harness.workspace.id !== workspace?.id) throw validationError('Harness API belongs to another workspace')
  const api = harness || (workspace ? makeHarnessApi(workspace, undefined, provider) : undefined)
  // A caller may supply an existing session API while targeting another provider.
  const scoped: HarnessApi | undefined = workspace && harness && (provider || !harness.plugins)
    ? { ...harness, plugins: makePluginDirectory(harness.workspace || workspace, () => scoped!, provider) } : api
  const sources: SourceDescription[] = [{ scope: 'builtin', name: 'builtin', file: null, error: null, modes: BUILTIN_MODES.map(mode => mode.id) }]
  const pluginModes = new Map<string, ModeEntry>()
  const bundledIds = new Set<string>()
  const modelSettings = new Map<string, ModelSettingDescriptor>()
  const policies: Policy[] = []
  const candidates = loadPlugins(workspace, { includeDisabled: true }).flatMap(plugin => {
    const source: SourceDescription = { scope: plugin.scope, name: plugin.name, file: plugin.file, error: plugin.error, modes: [] }
    if (plugin.scope === 'bundled') source.enabled = !plugin.disabled
    sources.push(source)
    return plugin.exports ? [{ plugin, source, published: publication(plugin) }] : []
  })
  // The first successful definition owns a manifest ID. If a candidate fails,
  // the next one is visible before its own getModes runs.
  const eligible = () => {
    const seen = new Set<string>()
    return candidates.flatMap(({ source, published }) => {
      const id = published.info.manifest?.id
      if (source.error !== null || (id && seen.has(id))) return []
      if (id) seen.add(id)
      return [published]
    })
  }
  plugins.push(...eligible())
  for (const { plugin, source, published } of candidates) {
    if (!plugin.exports) continue
    try {
      const settings = normalizeModelSettings(plugin.exports)
      if (!plugins.includes(published)) throw validationError(`duplicate plugin id: ${published.info.id}`)
      for (const setting of settings) if (modelSettings.has(setting.id)) throw validationError(`duplicate model setting id: ${setting.id}`)
      const list = plugin.exports.getModes ? plugin.exports.getModes(scoped as HarnessApi) : []
      if (!Array.isArray(list)) throw new Error('getModes() must return an array')
      const seen = new Set<string>()
      const reserved = new Set([...RESERVED_MODES, ...bundledIds, ...(plugin.scope === 'bundled' ? [] : BUNDLED_PLUGINS)])
      const entries: ModeEntry[] = list.map(mode => ({
        ...normalizeMode(mode, { reserved, seen, modelSettings: settings }),
        ...(plugin.exports?.manifest ? { manifest: plugin.exports.manifest } : {}),
        scope: plugin.scope, source: plugin.name, file: plugin.file,
      }))
      for (const setting of settings) modelSettings.set(setting.id, setting)
      for (const entry of entries) {
        const shadowed = pluginModes.get(entry.id)
        pluginModes.set(entry.id, shadowed ? { ...entry, shadows: `${shadowed.scope}:${shadowed.source}` } : entry)
        if (plugin.scope === 'bundled') bundledIds.add(entry.id)
      }
      source.modes = entries.map(entry => entry.id)
    } catch (error) {
      source.error = formatError(error)
      published.finish([])
      plugins.splice(0, plugins.length, ...eligible())
      log(`failed to load modes from ${plugin.file}: ${source.error}`)
      continue
    }
    if (typeof plugin.exports.policy === 'function') policies.push({ scope: plugin.scope, name: plugin.name, file: plugin.file, fn: plugin.exports.policy })
  }
  const entries = [...pluginModes.values()]
  for (const plugin of plugins) plugin.finish(entries)
  const ruleSets = [rules.readRules(null), ...(workspace ? [rules.readRules(workspace)] : [])]
  const resolved: ResolvedRegistry = {
    workspace: workspace || null, sources, ruleSets, rules: ruleSets.flatMap(set => set.rules), policies,
    modes: [...BUILTIN_MODES, ...entries],
    modelSettings: [...modelSettings.values()],
    tools: builtins.TOOLS.map(tool => ({ ...tool, scope: 'builtin', source: 'builtin' })),
    panels: builtins.PANELS.filter(panel => !sources.some(source => source.enabled === false && source.name === panel.id))
      .map(panel => ({ ...panel, scope: 'builtin', source: 'builtin' })),
  }
  return { resolved, plugins }
})
export const resolve = (workspace: Workspace | null, options: ResolveOptions = {}): ResolvedRegistry =>
  collect(workspace, options).resolved
export const listModelSettings = (workspace: Workspace | null): ModelSettingDescriptor[] => resolve(workspace).modelSettings
const defaultDecision = (resolved: ResolvedRegistry, kind: RegistryKind, id: string, mode?: string): Decision => {
  if (kind !== 'tool') return { effect: 'allow', by: 'default', reason: `${kind} is registered` }
  const tool = resolved.tools.find(item => item.id === id)
  const entry = resolved.modes.find(item => item.id === mode)
  if (tool?.modes.includes('*')) return { effect: 'allow', by: 'default', reason: `${id} applies to every mode` }
  if (entry?.base && tool?.modes.includes(entry.base)) return { effect: 'allow', by: 'default', reason: `${id} applies to base mode ${entry.base}` }
  if (mode && tool?.modes.includes(mode)) return { effect: 'allow', by: 'default', reason: `${id} opts into ${mode}` }
  if (entry?.tools.includes(id)) return { effect: 'allow', by: 'default', reason: `${mode} lists ${id}` }
  return { effect: 'deny', by: 'default', reason: `${id} is not enabled for ${mode}` }
}
export const decide = (resolved: ResolvedRegistry, { kind, id, mode, provider }: { kind: RegistryKind; id: string; mode?: string; provider?: string }): Decision => {
  const ctx = { workspace: resolved.workspace?.id, mode: kind === 'tool' ? mode : undefined, provider: kind === 'panel' ? undefined : provider }
  let decision = defaultDecision(resolved, kind, id, ctx.mode)
  const rule = rules.pickRule(resolved.rules, kind, id, ctx)
  if (rule) decision = { effect: rule.effect, by: 'rule', rule: rule.id, scope: rule.scope, file: rule.file, reason: rule.note || `${rule.effect} by ${rule.scope} rule ${rule.id}` }
  for (const policy of resolved.policies) {
    try {
      const out = policy.fn({ kind, id, workspace: resolved.workspace, mode: ctx.mode, provider: ctx.provider, decision })
      if (out && (out.effect === 'allow' || out.effect === 'deny')) {
        decision = { effect: out.effect, by: 'policy', scope: policy.scope, source: policy.name, file: policy.file,
          reason: typeof out.reason === 'string' && out.reason ? out.reason : `${out.effect} by ${policy.scope} policy ${policy.name}` }
      }
    } catch (error) { log(`policy in ${policy.file} failed: ${formatError(error)}`) }
  }
  if (decision.effect === 'deny' && builtins.LOCKED[kind].includes(id)) decision = { effect: 'allow', by: 'locked', reason: `${id} cannot be denied`, overridden: decision }
  return decision
}
const withDecision = (resolved: ResolvedRegistry, kind: RegistryKind, provider?: string) => <T extends { id: string; base?: string }>(entry: T): T & { decision: Decision; providerModes?: unknown } => ({
  ...entry, ...(kind === 'mode' ? { providerModes: describeProviderModes(entry.base || 'agent', provider) } : {}),
  decision: decide(resolved, { kind, id: entry.id, provider }),
})
const findRegisteredMode = (resolved: ResolvedRegistry, id: string, provider?: string) => {
  const entry = resolved.modes.find(mode => mode.id === id)
  return entry ? withDecision(resolved, 'mode', provider)(entry) : null
}
export const findMode = (workspace: Workspace | null, id: string, opts: ResolveOptions = {}) =>
  findRegisteredMode(resolve(workspace, opts), id, opts.provider)
const requireRegisteredMode = (resolved: ResolvedRegistry, id: string, provider?: string) => {
  const entry = findRegisteredMode(resolved, id, provider)
  if (!entry) assertBundledPluginEnabled(resolved.workspace, id)
  if (!entry) throw Object.assign(new Error(`unknown run mode: ${id}`), { status: 400 })
  if (entry.decision.effect === 'deny') throw Object.assign(new Error(`mode ${id} is not allowed here: ${entry.decision.reason}`), { status: 403 })
  return entry
}
export const requireMode = (workspace: Workspace | null, id: string, opts: ResolveOptions = {}) =>
  requireRegisteredMode(resolve(workspace, opts), id, opts.provider)

// Resolve the declaration, owner and authorization together for every call.
export const makePluginDirectory = (workspace: Workspace, api: () => HarnessApi, provider?: string) => {
  const { id, cwd, name } = workspace
  const { writeDir } = require('../config')
  const persisted = /^[a-zA-Z0-9_-]+$/.test(id) &&
    require('node:fs').existsSync(require('../store/paths').workspaceFile(id, writeDir))
  return createDirectory(id, api, provider, () => {
    // A retained API must never follow a move or rename into a different set
    // of targeted plugins. Transient workspaces have no backing store.
    const live: Workspace | null = persisted ? require('../store/workspaceStore').loadWorkspace(id, writeDir) : workspace
    if (!live || live.deleted || live.id !== id || live.cwd !== cwd || live.name !== name) {
      throw validationError('Plugin workspace is unavailable or changed')
    }
    const { plugins, resolved } = collect(live, { harness: api() })
    return { workspace: Object.freeze({ ...live }), plugins, requireMode: (mode, caller) => requireRegisteredMode(resolved, mode, caller) }
  })
}
export const toolsFor = (workspace: Workspace | null, { mode, provider }: { mode?: string; provider?: string } = {}): string[] => {
  const resolved = resolve(workspace)
  return resolved.tools.filter(tool => decide(resolved, { kind: 'tool', id: tool.id, mode, provider }).effect === 'allow').map(tool => tool.id)
}
export interface RegisteredAgentTool extends AgentTool {
  mode: string
  saved: SavedModeDescriptor
}
export const agentToolsFor = (workspace: Workspace | null, provider?: string): RegisteredAgentTool[] => {
  const resolved = resolve(workspace, { provider })
  return resolved.modes.flatMap(entry => {
    if (!entry.agentTools?.length || decide(resolved, { kind: 'mode', id: entry.id, provider }).effect !== 'allow') return []
    return entry.agentTools.map(tool => ({ ...tool, mode: entry.id, saved: turnDescriptor(entry) }))
  })
}
// Recursion also removes pipeline parsers and future nested callbacks.
const withoutFunctions = (value: unknown): unknown => {
  if (typeof value === 'function' || value === undefined) return undefined
  if (Array.isArray(value)) return value.map(withoutFunctions).filter(item => item !== undefined)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, item]) => typeof item !== 'function' && item !== undefined).map(([key, item]) => [key, withoutFunctions(item)]))
  return value
}
export const describeMode = (entry: ModeEntry): unknown => {
  const { buildPrompt: _build, instructions, onComplete: _complete, launch: _launch, createRuntime: _runtime, workflow: _workflow, turnOverrides: _overrides, analytics, ...mode } = entry
  return withoutFunctions({
    ...mode,
    ...(entry.workflow ? { workflow: true } : {}),
    ...(entry.createRuntime ? { runtime: true } : {}),
    ...(analytics ? { analytics: { version: analytics.version } } : {}),
    instructions: typeof instructions === 'string' ? instructions : instructions ? '(function)' : null,
  })
}
export const onSurface = (entry: { surfaces?: readonly string[] } | null | undefined, surface: ModeSurface): boolean =>
  (entry?.surfaces || ['session']).includes(surface)
// Without a surface every allowed mode is listed; each entry carries its surfaces.
// A surface only narrows what is offered. Rules and policies decide what may run.
export const listAllowed = (workspace: Workspace | null, { provider, surface }: ResolveOptions & { surface?: string } = {}) => {
  if (surface !== undefined && !(MODE_SURFACES as readonly string[]).includes(surface)) {
    throw validationError(`surface must be one of ${MODE_SURFACES.join(', ')}`)
  }
  const resolved = resolve(workspace)
  return {
    modes: resolved.modes.filter(mode => surface === undefined || onSurface(mode, surface as ModeSurface))
      .map(withDecision(resolved, 'mode', provider)).filter(mode => mode.decision.effect === 'allow').map(describeMode),
    panels: resolved.panels.map(withDecision(resolved, 'panel', provider)).filter(panel => panel.decision.effect === 'allow'),
  }
}
export interface PluginError { scope: Scope; name: string; file: string | null; error: string }
// Every plugin failure in one list: loading, modes, prompts, and MCP services.
// The first error per plugin wins. Used to alert without blocking the harness.
export const pluginErrors = (workspace: Workspace | null, resolved: ResolvedRegistry = resolve(workspace)): PluginError[] => {
  const found = new Map<string, PluginError>()
  const add = (scope: Scope, name: string, file: string | null, error: string | null): void => {
    const key = `${scope}:${name}`
    if (error && !found.has(key)) found.set(key, { scope, name, file, error })
  }
  for (const source of resolved.sources) add(source.scope, source.name, source.file, source.error)
  try {
    const overlay: { errors: PluginError[] } = require('../prompts/overlays').resolve(workspace ? { workspace } : {})
    for (const item of overlay.errors) add(item.scope, item.name, item.file, item.error)
    const mcp: { sources: { scope: Scope; source: string; file: string | null; error: string | null }[] } = require('./mcp').describe(workspace)
    for (const source of mcp.sources) add(source.scope, source.source, source.file, source.error)
  } catch (error) { log(`failed to collect plugin errors: ${formatError(error)}`) }
  return [...found.values()]
}
export const explain = (workspace: Workspace | null, { provider }: ResolveOptions = {}) => {
  const resolved = resolve(workspace)
  const errors = pluginErrors(workspace, resolved)
  return {
    workspace: workspace ? { id: workspace.id, name: workspace.name, cwd: workspace.cwd } : null,
    provider: provider || null,
    sources: resolved.sources.map(source => ({ ...source,
      error: source.error || errors.find(item => item.scope === source.scope && item.name === source.name)?.error || null })),
    mcp: require('./mcp').describe(workspace),
    rules: resolved.ruleSets.map(({ scope, file, rules: list, error }) => ({ scope, file, error,
      rules: list.map(({ scope: _scope, file: _file, ...rule }) => rule) })),
    policies: resolved.policies.map(({ scope, name, file }) => ({ scope, name, file })),
    modes: resolved.modes.map(withDecision(resolved, 'mode', provider)).map(describeMode),
    flags: describeFlags(resolved.modes), panels: resolved.panels.map(withDecision(resolved, 'panel', provider)),
    tools: resolved.tools.map(tool => ({ ...tool, byMode: Object.fromEntries(resolved.modes.map(mode =>
      [mode.id, decide(resolved, { kind: 'tool', id: tool.id, mode: mode.id, provider })])) })),
  }
}
