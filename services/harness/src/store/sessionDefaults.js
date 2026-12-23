const paths = require('./paths')
const { readJson } = require('./jsonFile')
const { readSection, updateSection } = require('./metadata')
const { listProviders } = require('../agents/driver')
const { readCatalog } = require('../agents/modelCatalog')
const { normalizeCodexOptions } = require('../agents/providers/codexOptions')
const { normalizeGrokOptions } = require('../agents/providers/grokOptions')
const { normalizeClaudeOptions } = require('../agents/providers/claudeOptions')

const CONTEXTS = ['harness', 'external']
const NORMALIZERS = { codex: normalizeCodexOptions, grok: normalizeGrokOptions, claude: normalizeClaudeOptions }
const storageOptions = (writeDir) => ({ writeDir, legacy: () => readJson(paths.sessionDefaultsFile(writeDir), {}) })

const invalid = (message) => Object.assign(new Error(message), { status: 400 })

const requireObject = (value, name) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(`${name} must be an object`)
}

const validateContext = (context) => {
  if (!CONTEXTS.includes(context)) throw invalid('defaultsContext must be harness or external')
  return context
}

const normalizeOptions = (provider, value) => {
  try {
    return NORMALIZERS[provider](value)
  } catch (err) {
    throw invalid(err.message)
  }
}

const normalizeModels = (provider, models) => {
  requireObject(models, `${provider} model defaults`)
  return Object.fromEntries(Object.entries(models).map(([model, options]) => {
    if (!model.trim()) throw invalid('model id must be a nonempty string')
    requireObject(options, `${provider} model options`)
    if (Object.hasOwn(NORMALIZERS, provider)) return [model, normalizeOptions(provider, options)]
    if (Object.keys(options).length) throw invalid(`${provider} does not support model options`)
    return [model, {}]
  }))
}

const normalizePreset = (value) => {
  requireObject(value, 'session preset')
  for (const key of Object.keys(value)) {
    if (!['provider', 'model', ...Object.keys(NORMALIZERS)].includes(key)) throw invalid(`Unknown session preset field: ${key}`)
  }
  if (!listProviders().includes(value.provider)) throw invalid(`unknown provider: ${value.provider}`)
  if (value.model !== null && (typeof value.model !== 'string' || !value.model.trim())) {
    throw invalid('model must be a nonempty string or null')
  }
  const preset = { provider: value.provider, model: value.model }
  for (const provider of Object.keys(NORMALIZERS)) {
    if (value[provider] !== undefined || provider === value.provider) {
      preset[provider] = normalizeOptions(provider, value[provider])
    }
  }
  return preset
}

const catalogPreset = (provider, catalog, context) => {
  if (!listProviders().includes(provider)) throw invalid(`unknown provider: ${provider}`)
  const models = catalog[provider] || []
  const model = models.find((entry) => entry.isDefault) || models[0]
  const reasoningEffort = context === 'external' && provider === 'codex' ? 'high' : model?.defaultReasoningEffort
  const options = Object.hasOwn(NORMALIZERS, provider)
    ? { [provider]: normalizeOptions(provider, reasoningEffort
      ? { reasoningEffort } : {}) }
    : {}
  return { provider, model: model?.id || null, ...options }
}

const initialDefaults = (catalog) => ({
  harness: {
    provider: 'codex',
    model: catalog.codex?.[0]?.id || null,
    codex: normalizeCodexOptions({ reasoningEffort: 'high' }),
  },
  external: {
    ...catalogPreset('cursor', catalog),
    ...(catalog.cursor?.some((model) => model.id === 'grok-4.7') ? { model: 'grok-4.7' } : {}),
  },
})

const normalizeContext = (value, catalog, context, previous) => {
  requireObject(value, 'session defaults context')
  const { providers: entries, ...legacy } = value
  const preset = normalizePreset({ ...legacy, model: legacy.model === undefined && entries !== undefined ? null : legacy.model })
  const providers = Object.fromEntries(listProviders().map(provider => [
    provider, previous?.providers?.[provider] || catalogPreset(provider, catalog, context),
  ]))
  if (entries === undefined) {
    // Old clients can still save their preset without erasing other providers.
    for (const provider of Object.keys(NORMALIZERS)) {
      if (legacy[provider] !== undefined) providers[provider] = { ...providers[provider], [provider]: preset[provider] }
    }
    const { models } = providers[preset.provider]
    providers[preset.provider] = { provider: preset.provider, model: preset.model,
      ...(models === undefined ? {} : { models }),
      ...(Object.hasOwn(NORMALIZERS, preset.provider) ? { [preset.provider]: preset[preset.provider] } : {}),
    }
  } else {
    requireObject(entries, 'provider presets')
    for (const [provider, entry] of Object.entries(entries)) {
      if (!listProviders().includes(provider)) throw invalid(`unknown provider: ${provider}`)
      requireObject(entry, `${provider} preset`)
      if (entry.provider !== undefined && entry.provider !== provider) throw invalid(`provider preset must use ${provider}`)
      const { models, ...fields } = entry
      const normalized = normalizePreset({ ...fields, provider })
      const savedModels = models === undefined ? providers[provider].models : normalizeModels(provider, models)
      if (savedModels !== undefined) normalized.models = savedModels
      providers[provider] = normalized
    }
  }
  if (context === 'external' && !providers.codex.codex.reasoningEffort) {
    providers.codex = { ...providers.codex, codex: { ...providers.codex.codex, reasoningEffort: 'high' } }
  }
  // Keep the selected preset at the top level for existing readers.
  const { models, ...selected } = providers[preset.provider]
  return { ...selected, providers }
}

const buildDefaults = (catalog, stored) => {
  const defaults = Object.fromEntries(Object.entries(initialDefaults(catalog))
    .map(([context, preset]) => [context, normalizeContext(preset, catalog, context)]))
  for (const context of CONTEXTS) {
    if (stored?.[context] === undefined) continue
    try {
      defaults[context] = normalizeContext(stored[context], catalog, context)
    } catch (err) {
      if (err.status !== 400) throw err
    }
  }
  return defaults
}

// Only the API owns the settings cache. Other processes read the API's saved changes.
let cache

const getSessionDefaults = (writeDir) => {
  const catalog = readCatalog()
  if (!cache || cache.writeDir !== writeDir) {
    return buildDefaults(catalog, readSection('sessionDefaults', storageOptions(writeDir)))
  }
  if (cache.catalog !== catalog) {
    cache.defaults = buildDefaults(catalog, cache.stored)
    cache.catalog = catalog
  }
  return cache.defaults
}

const preloadSessionDefaults = (writeDir) => {
  const stored = readSection('sessionDefaults', storageOptions(writeDir))
  const catalog = readCatalog()
  cache = { writeDir, stored, catalog, defaults: buildDefaults(catalog, stored) }
}

const saveSessionDefaults = (value, writeDir) => {
  requireObject(value, 'session defaults')
  for (const key of Object.keys(value)) {
    if (!CONTEXTS.includes(key)) throw invalid(`Unknown session defaults context: ${key}`)
  }
  const catalog = readCatalog()
  const previous = getSessionDefaults(writeDir)
  const saved = Object.fromEntries(CONTEXTS.map((context) => [context, normalizeContext(value[context], catalog, context, previous[context])]))
  updateSection('sessionDefaults', () => saved, storageOptions(writeDir))
  if (cache && cache.writeDir === writeDir) cache = { writeDir, stored: saved, catalog, defaults: saved }
  return saved
}

// Apply only at caller entry points so delegated and workflow sessions retain their inheritance rules.
const resolveSessionDefaults = (request = {}, writeDir) => {
  requireObject(request, 'session request')
  const context = validateContext(request.defaultsContext === undefined ? 'external' : request.defaultsContext)
  const saved = getSessionDefaults(writeDir)[context]
  const provider = request.provider === undefined ? saved.provider : request.provider
  const base = Object.hasOwn(saved.providers, provider) ? saved.providers[provider] : catalogPreset(provider, readCatalog(), context)
  const model = request.model === undefined ? base.model : request.model
  const resolved = { provider, model }
  if (Object.hasOwn(NORMALIZERS, provider)) {
    const explicit = request[provider]
    if (explicit !== undefined) requireObject(explicit, `${provider} options`)
    const options = typeof request.model === 'string' && base.models && Object.hasOwn(base.models, request.model)
      ? base.models[request.model] : base[provider]
    resolved[provider] = { ...options, ...explicit }
  }
  return normalizePreset(resolved)
}

module.exports = { preloadSessionDefaults, getSessionDefaults, saveSessionDefaults, resolveSessionDefaults, validateContext }
