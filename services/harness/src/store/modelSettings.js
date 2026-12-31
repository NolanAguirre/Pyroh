const path = require('path')
const config = require('../config')
const { readJson } = require('./jsonFile')
const { readSection, updateSection } = require('./metadata')
const { listProviders } = require('../agents/driver')
const { readCatalog } = require('../agents/modelCatalog')
const { providerMode } = require('../agents/providerModes')
const { normalizeCodexOptions } = require('../agents/providers/codexOptions')
const { normalizeGrokOptions } = require('../agents/providers/grokOptions')
const { normalizeClaudeOptions } = require('../agents/providers/claudeOptions')
const { sessionModel } = require('../prompt/context')

const HARNESS_BRIEFING_MODEL = process.env.HARNESS_BRIEFING_MODEL
const HARNESS_SUMMARIZER_MODEL = process.env.HARNESS_SUMMARIZER_MODEL
const HARNESS_KANBAN_MODEL = process.env.HARNESS_KANBAN_MODEL
const NORMALIZERS = { codex: normalizeCodexOptions, grok: normalizeGrokOptions, claude: normalizeClaudeOptions }
const TARGET_FIELDS = ['provider', 'model', ...Object.keys(NORMALIZERS)]
const SETTING_ID = /^[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9-]*$/
const invalid = (message, status = 400) => Object.assign(new Error(message), { status })
const settingsFile = (writeDir = config.writeDir) => path.join(writeDir, 'model-settings.json')
const storageOptions = (writeDir) => ({ writeDir, legacy: () => readJson(settingsFile(writeDir), {}) })

const exploration = {
  id: 'harness:exploration', pluginId: 'harness', label: 'Exploration model', group: 'Subagents',
  description: 'Choose the provider and model for exploration and fact-finding. Harness applies your reasoning effort when a subagent requests this model from this provider.',
  supportedProviders: ['claude', 'codex', 'cursor', 'grok'],
  allowInherit: false, reasoningOnly: true, default: { provider: 'cursor', model: 'grok-4.7' },
}

const safeObject = (value, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw invalid(`${label} must be a plain object`)
  for (const key of Reflect.ownKeys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, key)
    if (typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key) || !Object.hasOwn(field, 'value')) {
      throw invalid(`${label} contains an unsafe field`)
    }
  }
  return value
}

const builtins = () => [
  ['briefing', 'Briefing', 'claude', HARNESS_BRIEFING_MODEL?.trim() || 'sonnet'],
  ['session-summary', 'Session summaries', 'claude', HARNESS_SUMMARIZER_MODEL?.trim() || 'sonnet'],
  ['kanban-assistant', 'Kanban assistant', 'claude', HARNESS_KANBAN_MODEL?.trim() || 'sonnet'],
  ['ai-archive', 'AI archive', 'cursor', 'gpt-6.2-sol'],
].map(([id, label, provider, model]) => ({
  id: `harness:${id}`, pluginId: 'harness', label, group: 'Internal services',
  description: 'Runs with native tools disabled. Supported providers: Claude and Cursor.',
  supportedProviders: ['claude', 'cursor'],
  allowInherit: false, mode: 'ask', default: { provider, model },
}))

const assertProviderMode = (provider, mode) => {
  if (!listProviders().includes(provider)) throw invalid(`Unknown provider: ${provider}`)
  if (require(`../agents/providers/${provider}`).implemented === false) throw invalid(`Provider is unavailable: ${provider}`)
  if (!mode) return
  try { providerMode(provider, mode) } catch (error) { throw invalid(error.message) }
  // Match the existing restricted-child guard: Grok's transport cannot enforce these modes.
  if (['grok', 'google'].includes(provider) && mode !== 'agent') throw invalid(`Restricted ${mode} calls require Cursor, Codex, or Claude.`)
}

const supportsEffort = (entry, effort) => Array.isArray(entry?.supportedReasoningEfforts) &&
  entry.supportedReasoningEfforts.some(option => (typeof option === 'string' ? option : option.reasoningEffort) === effort)

const normalizeValue = (value, definition, { checkCatalog = true, preserved = [] } = {}) => {
  safeObject(value, `Model setting ${definition.id}`)
  for (const key of Object.keys(value)) if (!TARGET_FIELDS.includes(key)) throw invalid(`Unknown model setting field: ${key}`)
  if (value.model === 'inherit') {
    if (!definition.allowInherit) throw invalid(`${definition.id} cannot inherit without a parent`)
    if (Object.keys(value).length !== 1) throw invalid('An inherit value must contain only model')
    return { model: 'inherit' }
  }
  assertProviderMode(value.provider, definition.mode)
  if (definition.supportedProviders && !definition.supportedProviders.includes(value.provider)) {
    throw invalid(`Supported providers for ${definition.id}: ${definition.supportedProviders.join(', ')}`)
  }
  if (value.model !== null && (typeof value.model !== 'string' || !value.model.trim() || value.model !== value.model.trim())) {
    throw invalid('model must be a nonempty model ID or null')
  }
  const catalog = readCatalog()
  const models = catalog[value.provider] || []
  const entry = value.model === null && definition.reasoningOnly
    ? models.find(model => model.isDefault) || models[0]
    : models.find(model => model.id === value.model)
  const existing = preserved.some(target => target?.provider === value.provider && target.model === value.model)
  if (checkCatalog && value.model !== null && !entry && !existing) throw invalid(`Unknown model for ${value.provider}: ${value.model}`)
  const result = { provider: value.provider, model: value.model }
  for (const provider of Object.keys(NORMALIZERS)) {
    if (value[provider] === undefined) continue
    safeObject(value[provider], `${provider} options`)
    if (definition.reasoningOnly && (provider !== value.provider || Object.keys(value[provider]).some(key => key !== 'reasoningEffort'))) {
      throw invalid(`${definition.id} only accepts reasoning effort for the selected provider`)
    }
    try {
      NORMALIZERS[provider](value[provider])
      result[provider] = { ...value[provider] }
    }
    catch (error) { throw invalid(error.message) }
  }
  const effort = result[value.provider]?.reasoningEffort
  if (checkCatalog && effort && (definition.reasoningOnly || Array.isArray(entry?.supportedReasoningEfforts)) && !supportsEffort(entry, effort)) {
    throw invalid(`${entry?.id || value.model || value.provider} does not support reasoning effort ${effort}`)
  }
  return result
}

const definitions = (workspace) => {
  const entries = [exploration, ...builtins(), ...require('../registry').listModelSettings(workspace || null)]
  const seen = new Set()
  return entries.map(entry => {
    if (!SETTING_ID.test(entry.id) || seen.has(entry.id)) throw invalid(`Invalid or duplicate model setting ID: ${entry.id}`)
    seen.add(entry.id)
    const { id, pluginId, label, description, group, allowInherit, mode } = entry
    return { id, pluginId, label, ...(description === undefined ? {} : { description }),
      ...(group === undefined ? {} : { group }), allowInherit, ...(mode === undefined ? {} : { mode }),
      ...(entry.supportedProviders ? { supportedProviders: entry.supportedProviders } : {}),
      ...(entry.reasoningOnly ? { reasoningOnly: true } : {}),
      default: normalizeValue(entry.default, entry, { checkCatalog: false }) }
  })
}

const readValues = (writeDir) => safeObject(readSection('modelSettings', storageOptions(writeDir)), 'Saved model settings')
const explorationTarget = (writeDir = config.writeDir) => {
  const target = readValues(writeDir)[exploration.id] ?? exploration.default
  if (target.model) return target
  const models = readCatalog()[target.provider] || []
  const model = models.find(item => item.isDefault) || models[0]
  // A missing catalog must not switch a saved provider back to the global default.
  return model ? { ...target, model: model.id } : target
}

const describe = (entries, stored) => ({
  settings: entries.map(entry => ({ ...entry, value: Object.hasOwn(stored, entry.id) ? stored[entry.id] : entry.default })),
  values: Object.fromEntries(entries.filter(entry => Object.hasOwn(stored, entry.id)).map(entry => [entry.id, stored[entry.id]])),
})

const getModelSettings = ({ workspace, writeDir = config.writeDir } = {}) => describe(definitions(workspace), readValues(writeDir))

const patchModelSettings = (body, { workspace, writeDir = config.writeDir } = {}) => {
  safeObject(body, 'Model settings patch')
  if (Object.keys(body).some(key => key !== 'values')) throw invalid('Model settings patch accepts only values')
  safeObject(body.values, 'values')
  const entries = definitions(workspace)
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const saved = updateSection('modelSettings', (stored) => {
    const next = { ...safeObject(stored, 'Saved model settings') }
    for (const [id, value] of Object.entries(body.values)) {
      const entry = byId.get(id)
      if (!entry) throw invalid(`Model setting is not registered in this workspace: ${id}`)
      if (value === null) delete next[id]
      else next[id] = normalizeValue(value, entry, { preserved: [entry.default, next[id]] })
    }
    return next
  }, storageOptions(writeDir))
  return describe(entries, saved)
}

const targetOptions = (value = {}) => {
  safeObject(value, 'Run target')
  return Object.fromEntries(TARGET_FIELDS.filter(key => value[key] !== undefined).map(key => [key, value[key]]))
}

const resolveModelSetting = (id, { workspace, parent, explicit = {}, mode, writeDir = config.writeDir } = {}) => {
  const entry = id ? definitions(workspace).find(item => item.id === id) : {
    id: 'run:target', allowInherit: true, default: { model: 'inherit' },
  }
  if (!entry) throw invalid(`Model setting is not registered in this workspace: ${id}`)
  const definition = { ...entry, mode: mode || entry.mode }
  const requested = targetOptions(explicit)
  const stored = id ? readValues(writeDir) : {}
  const hasExplicit = Object.keys(requested).length > 0
  let value = hasExplicit ? requested : Object.hasOwn(stored, id) ? stored[id] : entry.default
  const parentTarget = parent ? { provider: parent.provider, model: sessionModel(parent) || null } : null
  if (hasExplicit && value.model !== 'inherit') {
    const provider = value.provider ?? parentTarget?.provider
    value = { ...value, provider, model: value.model === undefined
      ? provider === parentTarget?.provider ? parentTarget.model : null : value.model }
  }
  value = normalizeValue(value, definition, { checkCatalog: hasExplicit, preserved: [parentTarget, entry.default, stored[id]] })
  if (value.model === 'inherit') {
    if (!parentTarget) throw invalid(`${definition.id} requires a parent to inherit`)
    assertProviderMode(parentTarget.provider, definition.mode)
    return { ...parentTarget, ...Object.fromEntries(Object.keys(NORMALIZERS)
      .filter(provider => parent[provider] !== undefined).map(provider => [provider, { ...parent[provider] }])) }
  }
  const matchesParent = parentTarget && value.provider === parentTarget.provider && value.model === parentTarget.model
  const options = Object.hasOwn(NORMALIZERS, value.provider)
    ? { [value.provider]: NORMALIZERS[value.provider]({ ...(matchesParent ? parent[value.provider] : {}), ...value[value.provider] }) } : {}
  return { provider: value.provider, model: value.model, ...options }
}

const requestWorkspace = (req, writeDir = config.writeDir) => {
  const id = req.query.workspaceId ?? req.session?.workspaceId
  if (id === undefined) return null
  if (typeof id !== 'string' || !/^w_[a-z0-9_]+$/i.test(id)) throw invalid('workspaceId must be a workspace ID')
  const workspace = require('./workspaceStore').loadWorkspace(id, writeDir)
  if (!workspace || workspace.deleted) throw invalid('Workspace not found', 404)
  return workspace
}

module.exports = { getModelSettings, patchModelSettings, resolveModelSetting, explorationTarget, supportsEffort, targetOptions, requestWorkspace }
