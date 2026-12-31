const crypto = require('crypto')
const config = require('../config')
const store = require('../store/mcpRegistry')
const validate = require('./mcpValidation')
const { matchMcpKeywords } = require('../prompt/triggers')
const { fingerprint } = require('../harness/providerConfiguration')

const defaults = value => ({ enabled: true, alwaysInclude: false, aliases: [], keywords: [], promptTriggers: [],
  ...Object.fromEntries(['enabled', 'alwaysInclude', 'aliases', 'keywords', 'promptTriggers']
    .filter(key => value[key] !== undefined).map(key => [key, value[key]])) })
const builtins = () => [
  { id: 'harness:fal', name: 'harness_mcp_fal', label: 'fal image generation', aliases: ['fal'], alwaysInclude: false,
    description: 'Find fal models and their input schemas, generate images with a chosen model, and retrieve job progress and normalized image results. Generation uses the fal service API key and is billable. Select fal for a session or include it with mcp_include.',
    url: config.falMcpUrl, dynamic: null, requirements: ['local fal service', 'FAL_API_KEY or FAL_KEY for generation'], available: Boolean(config.falMcpUrl) },
  { id: 'harness:vision', name: 'vision', label: 'Vision MCP', aliases: ['vision'], alwaysInclude: true,
    description: 'Discover and read the workspace vision and append-only changelog. Writable sessions can create or edit the vision.',
    dynamic: 'run', requirements: ['HARNESS_MCP_URL', 'active authenticated workspace session'], available: Boolean(config.harnessMcpUrl) },
  { id: 'harness:diagrams', name: 'diagrams', label: 'Diagrams MCP', aliases: ['diagrams', 'diagram'],
    description: 'Read and draw workspace flows in the Diagrams view. Use create for one diagram or create_many for up to 100. Edit nodes and branches, arrange layouts and link modes.',
    promptTriggers: ['diagrams'], alwaysInclude: false, dynamic: 'run',
    requirements: ['HARNESS_MCP_URL', 'active authenticated workspace session', 'writable agent mode for edits'], available: Boolean(config.harnessMcpUrl) },
  { id: 'harness:operations', name: 'harness_mcp', label: 'Harness workspace operations', aliases: ['harness_mcp'],
    promptTriggers: ['newWorkspace'], alwaysInclude: false, dynamic: 'run',
    requirements: ['HARNESS_MCP_URL', 'workspace', 'active writable run', 'unrestricted internal role'], available: Boolean(config.harnessMcpUrl) },
  { id: 'harness:agents', name: 'harness_agents', label: 'Harness tools', aliases: ['harness_agents'], alwaysInclude: true,
    locked: true, dynamic: 'run', requirements: ['HARNESS_MCP_URL', 'active authenticated run'], available: Boolean(config.harnessMcpUrl) },
  { id: 'harness:dev-ids', name: 'mcpdevid', label: 'Development IDs', aliases: ['mcpdevid', 'dev-ids'], promptTriggers: ['devIds'],
    dynamic: 'session', requirements: ['HARNESS_MCP_URL', 'HARNESS_DEVID_MCP_URL', 'workspace'], available: Boolean(config.harnessMcpUrl && config.devIdMcpUrl) },
  { id: 'harness:memory', name: 'harness_memory', label: 'Memory', aliases: ['harness_memory'],
    description: 'Saves or deletes direct memories on explicit user request in writable chats. Transcript extraction can only create memories.',
    locked: true, dynamic: 'session', alwaysInclude: true, requirements: ['HARNESS_MEMORY_MCP_URL', 'create_memory tool permission', 'writable chat or extraction session'], available: Boolean(config.memoryMcpUrl) },
].map(entry => ({ ...entry, transport: 'http', scope: 'builtin', source: 'builtin', file: null, default: defaults(entry) }))
const serverName = id => `harness_mcp_${id.replace(/[^a-z0-9]/g, '_').slice(0, 32)}_${crypto.createHash('sha256').update(id).digest('hex').slice(0, 10)}`
const registration = (definition, namespace, source) => {
  const id = validate.reference(`${namespace}:${definition.id}`)
  return { id, localId: definition.id, label: definition.label || definition.id, description: definition.description || '',
    url: definition.url, transport: 'http', name: serverName(id), ...source, default: defaults(definition),
    locked: false, dynamic: null, available: true, requirements: [] }
}
const resolve = (workspace, { replacement } = {}) => {
  const scopes = [store.describe(null), ...(workspace ? [store.describe(workspace)] : [])]
    .map(layer => replacement?.scope === layer.scope ? { ...layer, ...replacement, error: null } : layer)
  for (const layer of scopes) if (layer.error) throw validate.invalid(`Invalid ${layer.scope} MCP configuration: ${layer.error}`)
  const entries = new Map(builtins().map(entry => [entry.id, entry]))
  const sources = []
  const pluginIds = new Set()
  const pluginSources = new Map()
  // A plugin with invalid MCP services loses only those services.
  const skip = (source, error) => {
    source.error = source.error || error.message
    process.stdout.write(`[${new Date().toISOString()}] [plugins] skipped MCP services from ${source.file || source.source}: ${error.message}\n`)
  }
  for (const plugin of require('./sources').loadPlugins(workspace)) {
    const source = { scope: plugin.scope, source: plugin.name, file: plugin.file, error: plugin.error, services: [] }
    sources.push(source)
    if (!plugin.exports?.mcpServices) continue
    try {
      const pluginId = plugin.exports.manifest.id
      if (pluginIds.has(pluginId)) throw validate.invalid(`Duplicate MCP plugin namespace: ${pluginId}`)
      const registered = validate.services(plugin.exports.mcpServices).map(definition => registration(definition, pluginId,
        { scope: plugin.scope, source: plugin.name, file: plugin.file, pluginId, pluginVersion: plugin.exports.manifest.version }))
      pluginIds.add(pluginId)
      for (const entry of registered) {
        entries.set(entry.id, entry)
        pluginSources.set(entry.id, source)
        source.services.push(entry.id)
      }
    } catch (error) { skip(source, error) }
  }
  for (const layer of scopes) {
    for (const definition of layer.services) {
      const entry = registration(definition, 'user', { scope: layer.scope, source: 'user', file: layer.file })
      const previous = entries.get(entry.id)
      pluginSources.delete(entry.id)
      entries.set(entry.id, { ...entry, ...(previous ? { shadows: { scope: previous.scope, file: previous.file } } : {}) })
    }
  }
  const aliases = new Map()
  const dropped = new Set()
  // Builtin and user services claim aliases first, so a plugin alias conflict
  // drops the plugin service instead of failing every turn.
  const claim = entry => {
    const overrides = scopes.filter(layer => Object.hasOwn(layer.settings, entry.id))
      .map(layer => ({ scope: layer.scope, value: layer.settings[entry.id] }))
    const effective = overrides.reduce((value, layer) => ({ ...value, ...layer.value }), entry.default)
    const names = [entry.id, ...effective.aliases]
    const taken = names.find(alias => aliases.has(alias) && aliases.get(alias) !== entry.id)
    if (taken !== undefined) {
      const error = validate.invalid(`Ambiguous MCP alias: ${taken}`)
      const source = pluginSources.get(entry.id)
      if (!source) throw error
      skip(source, error)
      source.services = source.services.filter(id => id !== entry.id)
      dropped.add(entry.id)
      return null
    }
    for (const alias of names) aliases.set(alias, entry.id)
    const selectionVersion = fingerprint({ entry, effective, revisions: scopes.map(layer => layer.revision) })
    return { ...entry, effective, overrides, selectionVersion }
  }
  const all = [...entries.values()]
  const claimed = new Map([...all.filter(entry => !pluginSources.has(entry.id)), ...all.filter(entry => pluginSources.has(entry.id))]
    .map(entry => [entry.id, claim(entry)]))
  const services = all.filter(entry => !dropped.has(entry.id)).map(entry => claimed.get(entry.id))
  return { services, aliases, scopes, sources,
    orphanSettings: scopes.flatMap(layer => Object.keys(layer.settings).filter(id => !entries.has(id)).map(id => ({ scope: layer.scope, id }))) }
}
const describe = workspace => {
  try {
    const { aliases, ...resolved } = resolve(workspace)
    return { ...resolved, aliases: Object.fromEntries(aliases), error: null,
      activation: 'next-provider-turn', keywordMatching: 'case-insensitive literal substring',
      precedence: ['builtin/plugin declaration', 'global user registration', 'workspace user registration', 'global settings', 'workspace settings'] }
  } catch (error) {
    return { services: [], aliases: {}, scopes: [store.describe(null), ...(workspace ? [store.describe(workspace)] : [])],
      sources: [], orphanSettings: [], error: error.message, activation: 'next-provider-turn' }
  }
}
const lookup = (resolved, reference) => {
  validate.reference(reference)
  const id = resolved.aliases.get(reference)
  const entry = resolved.services.find(entry => entry.id === id)
  if (!entry) throw validate.invalid(`Unknown registered MCP service: ${reference}`, 404)
  return entry
}
const availableFor = (entry, context) => entry.available
  && (!['harness:vision', 'harness:diagrams'].includes(entry.id) || require('../harness/visionAccess').availableFor(context))
  && (entry.id !== 'harness:operations' || require('../harness/workspaceAccess').availableFor(context))
  && (entry.id !== 'harness:dev-ids' || Boolean(context.workspaceId))
  && (entry.id !== 'harness:memory' || (context.mode === 'memory-extract'
    ? Boolean(context.memoryAllowed && context.sourceSessionId)
    : require('../harness/directMemory').availableFor(context)))
const evaluate = (resolved, text, context = {}, conditions = [], overlay) => {
  if (context.tokenOnly || context.textOnly) return []
  const applied = new Set(conditions.filter(condition => condition.effect === 'applied').map(condition => condition.id))
  const referenced = new Map()
  for (const [promptId, trigger] of overlay?.triggers || []) {
    if (!applied.has(promptId)) continue
    for (const reference of trigger.mcpServices || []) {
      const entry = lookup(resolved, reference)
      referenced.set(entry.id, [...(referenced.get(entry.id) || []), promptId])
    }
  }
  return resolved.services.map(entry => {
    const matches = matchMcpKeywords(text, entry.effective.keywords)
    const triggers = [...new Set([...entry.effective.promptTriggers.filter(id => applied.has(id)), ...(referenced.get(entry.id) || [])])]
    const reasons = [
      ...(context.selectedMcpIds?.includes(entry.id) ? ['session'] : []),
      ...(entry.effective.alwaysInclude ? ['alwaysInclude'] : []),
      ...(matches.length ? ['keyword'] : []),
      ...triggers.map(id => `prompt:${id}`),
    ]
    if (!reasons.length) return null
    const available = availableFor(entry, context)
    return { id: `mcp:${entry.id}`, serviceId: entry.id, label: entry.label, target: 'mcp', defaultOn: false,
      effect: entry.effective.enabled && available ? 'applied' : 'excluded', reasons, matches,
      description: !entry.effective.enabled ? 'MCP service is disabled' : !available ? 'MCP prerequisites are missing' : 'Selected for this session, subject to current settings and permissions' }
  }).filter(Boolean)
}
const workspaceForContext = context => context.workspace || (context.workspaceId
  ? require('../store/workspaceStore').loadWorkspace(context.workspaceId, config.writeDir)
  : context.cwd ? require('../store/workspaceStore').findWorkspaceByCwd(context.cwd, config.writeDir) : null)
const conditionsForPrompt = (text, context, conditions, overlay) => evaluate(resolve(workspaceForContext(context)), text, context, conditions, overlay)
const forTurn = (session, text, context, requests = []) => {
  const workspace = require('./harnessApi').sessionWorkspace(session)
  const resolved = resolve(workspace)
  const { evaluateConditions } = require('../prompt/conditions')
  const conditions = context.promptInputs
    ? context.promptInputs.flatMap(input => evaluateConditions(input.text, { ...context, ...input.context, skipMcp: true }))
    : evaluateConditions(text, { ...context, skipMcp: true })
  const overlay = require('../prompts/overlays').resolve(context)
  const selectionContext = { ...context, internalRole: session.internalRole,
    sourceSessionId: session.sourceSessionId, selectedMcpIds: session.mcpSelection?.ids || [] }
  const evaluation = evaluate(resolved, text, selectionContext, conditions, overlay)
  const selected = new Set(evaluation.filter(item => item.effect === 'applied').map(item => item.serviceId))
  const rejected = []
  for (const request of requests) {
    const entry = resolved.services.find(entry => entry.id === request.id)
    if (!entry || entry.selectionVersion !== request.selectionVersion || !entry.effective.enabled || !availableFor(entry, selectionContext) || entry.locked) {
      rejected.push({ id: request.id, reason: 'Registration or settings changed since inclusion was requested' })
      continue
    }
    selected.add(entry.id)
  }
  const services = context.tokenOnly || context.textOnly ? [] : resolved.services.filter(entry => selected.has(entry.id))
  const servers = services.flatMap(entry => {
    if (entry.id === 'harness:dev-ids') return session.workspaceId && config.harnessMcpUrl && config.devIdMcpUrl
      ? [{ name: entry.name, url: `${config.harnessMcpUrl}/mcp/dev-ids/${[session.workspaceId, session.id].map(encodeURIComponent).join('/')}` }] : []
    return entry.dynamic ? [] : [{ name: entry.name, url: entry.url }]
  })
  return { servers, evaluation, rejected, ids: services.map(entry => entry.id) }
}
module.exports = { resolve, describe, lookup, evaluate, conditionsForPrompt, forTurn }
