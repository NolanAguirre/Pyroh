const config = require('../config')
const paths = require('../store/paths')
const { readJson, writeJson } = require('../store/jsonFile')
const { TEMPLATES } = require('./templates')
const { listProviders } = require('../agents/driver')
const { PROVIDER_VERSIONS } = require('./providers')
const { TRIGGERS, NEGATIVE_TRIGGERS } = require('../prompt/triggers')
const overlays = require('./overlays')

const PLACEHOLDER = /\{\{(\w+)\}\}/g
const placeholders = (template) => [...new Set([...template.matchAll(PLACEHOLDER)].map((match) => match[1]))]
const badRequest = (message) => Object.assign(new Error(message), { status: 400 })
const byId = new Map()
for (const entry of TEMPLATES) {
  if (byId.has(entry.id)) throw new Error(`prompts: duplicate id ${entry.id}`)
  const declared = new Set(entry.vars.map((item) => item.name))
  const used = placeholders(entry.template)
  const undeclared = used.filter((name) => !declared.has(name))
  if (undeclared.length) throw new Error(`prompts: ${entry.id} uses undeclared vars ${undeclared.join(', ')}`)
  const unused = [...declared].filter((name) => !used.includes(name))
  if (unused.length) throw new Error(`prompts: ${entry.id} declares unused vars ${unused.join(', ')}`)
  byId.set(entry.id, entry)
}

const get = (id, context = {}, provider = context.provider) => {
  const entry = byId.get(id) || overlays.resolve(context, provider).definitions.get(id)
  if (!entry) throw new Error(`prompts: unknown prompt ${id}`)
  return entry
}

const selectVersion = (id, context = {}) =>
  byId.get(id)?.versions?.find(({ matches }) => matches(context))?.id ?? id

// Every provider registers every prompt. Trigger patterns stay shared;
// text and message targeting can be overridden at each registry scope.
const providers = new Map()
const registerProvider = (provider, versions = {}) => {
  if (providers.has(provider)) throw new Error(`prompts: duplicate provider ${provider}`)
  for (const id of Object.keys(versions)) get(id)
  providers.set(provider, new Map(TEMPLATES.map(({ id }) => [id, versions[id] ?? null])))
}
for (const provider of listProviders()) registerProvider(provider, PROVIDER_VERSIONS[provider])

const providerEntries = (provider) => {
  if (provider == null) return null
  const entries = providers.get(provider)
  if (!entries) throw badRequest(`prompts: unknown provider ${provider}`)
  return entries
}

const isRecord = (value) => value != null && typeof value === 'object' && !Array.isArray(value)
const validModel = (model) => typeof model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/.test(model)
  && !['constructor', 'prototype'].includes(model)
const validMode = (mode) => typeof mode === 'string' && /^[a-z0-9][a-z0-9_-]*$/.test(mode)
  && !['constructor', 'prototype'].includes(mode)
const validateScope = ({ model, mode } = {}) => {
  if (model != null && !validModel(model)) throw badRequest('model must be a model id')
  if (mode != null && !validMode(mode)) throw badRequest('mode must be a mode id')
  if (mode != null && model == null) throw badRequest('mode requires a model')
}
const own = (entries, key) => entries && Object.hasOwn(entries, key) ? entries[key] : undefined
const validMessageTypes = (value) => Array.isArray(value)
  && value.every(type => type === 'user' || type === 'agent')
const triggerOptions = () => TRIGGERS.map(({ id, label }) => ({ id, label }))
const triggerIds = new Set(TRIGGERS.map(({ id }) => id))
const supportsTriggerConditions = id => byId.has(id)
  && (get(id).firstMessage === true || triggerIds.has(id))
const validTriggerConditions = (value) => isRecord(value)
  && Object.keys(value).length === 2
  && ['onlyWhen', 'excludeWhen'].every(key => Object.hasOwn(value, key)
    && Array.isArray(value[key]) && value[key].every(id => triggerIds.has(id)))
  && !value.onlyWhen.some(id => value.excludeWhen.includes(id))
const validEdits = (entries) => Object.fromEntries(Object.entries(isRecord(entries) ? entries : {})
  .filter(([id, edit]) => /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(id) && !['constructor', 'prototype'].includes(id) && (typeof edit === 'string'
    || (isRecord(edit) && (edit.template == null || typeof edit.template === 'string')
      && (edit.messageTypes === undefined || validMessageTypes(edit.messageTypes))
      && (edit.includeOnce === undefined || typeof edit.includeOnce === 'boolean')
      && (edit.includeOncePerReference === undefined || (supportsIncludeOncePerReference(id) && typeof edit.includeOncePerReference === 'boolean'))
      && (edit.triggerConditions === undefined || (supportsTriggerConditions(id) && validTriggerConditions(edit.triggerConditions)))))))
const editText = (id, edit) => {
  const template = typeof edit === 'string' ? edit : edit?.template
  if (!template || !['delegationParent', 'delegationLeader', 'delegationGrokSubagent'].includes(id)) return template
  // Older saved instructions predate the exploration setting. Keep the operator's
  // surrounding text and expose the live placeholders in the prompt editor too.
  return template.replace(/\bUse (?:model )?grok[- ]4\.7(?: (?:via|with provider) cursor)? for (?=fact-finding|(?:code )?exploration)/gi,
    'Use model {{explorationModel}} with provider {{explorationProvider}} for ')
}

// Keep existing flat shared edits and $providers. Model edits are keyed by
// model id across providers, with optional overrides for each logical mode.
let overrides = null
const loadOverrides = () => {
  if (overrides) return overrides
  let stored = {}
  try {
    stored = readJson(paths.promptsFile(config.writeDir), {}) || {}
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err
  }
  overrides = {
    ...validEdits(stored),
    $providers: Object.fromEntries([...providers.keys()]
      .map((provider) => [provider, validEdits(stored.$providers?.[provider])])),
    $models: Object.fromEntries(Object.entries(isRecord(stored.$models) ? stored.$models : {})
      .filter(([model, entry]) => validModel(model) && isRecord(entry))
      .map(([model, entry]) => [model, {
        prompts: validEdits(entry.prompts),
        modes: Object.fromEntries(Object.entries(isRecord(entry.modes) ? entry.modes : {})
          .filter(([mode]) => validMode(mode))
          .map(([mode, edits]) => [mode, validEdits(edits)])),
      }])),
  }
  return overrides
}

const providerDefaultText = (id, provider, context = {}) => {
  const entry = get(id, context, provider)
  const version = providerEntries(provider)?.get(id)
  if (provider == null) return entry.template
  const shared = editText(id, loadOverrides()[id]) ?? entry.template
  return typeof version === 'function' ? version(shared, context) : version ?? shared
}
const providerText = (id, provider, context = {}) => {
  const fallback = providerDefaultText(id, provider, context)
  const edits = loadOverrides()
  return editText(id, provider == null ? edits[id] : edits.$providers[provider]?.[id]) ?? fallback
}
const modelEdits = (model) => own(loadOverrides().$models, model)
const selectedEdit = (id, provider, { model, mode } = {}) => {
  if (model != null) {
    const entry = modelEdits(model)
    return (mode == null ? entry?.prompts : own(entry?.modes, mode))?.[id]
  }
  const edits = loadOverrides()
  return provider == null ? edits[id] : edits.$providers[provider]?.[id]
}
const defaultText = (id, provider, context = {}) => {
  const { model, mode } = context
  if (model == null) return providerDefaultText(id, provider, context)
  const inherited = providerText(id, provider, context)
  return mode == null ? inherited : editText(id, modelEdits(model)?.prompts?.[id]) ?? inherited
}
const defaultMessageTypes = (id, provider, context = {}) => {
  const { model, mode } = context
  let types = get(id, context, provider).messageTypes ?? ['user', 'agent']
  if (provider != null || model != null) types = loadOverrides()[id]?.messageTypes ?? types
  if (model != null && provider != null) types = loadOverrides().$providers[provider]?.[id]?.messageTypes ?? types
  if (model != null && mode != null) types = modelEdits(model)?.prompts?.[id]?.messageTypes ?? types
  return types
}
const supportsIncludeOnce = (id, provider, context = {}) => !['bootstrapServices', 'devIds', 'devIdPaths', 'sessionIdPaths', 'runIdPaths', 'chatIdPaths', 'newWorkspace', 'addMemory', 'kanbanIds', 'kanbanReferences'].includes(id)
  && (overlays.resolve(context, provider).entries.get(id)?.firstMessage === true || triggerIds.has(id)
    || overlays.resolve(context, provider).triggers.has(id))
const defaultIncludeOnce = (id, provider, context = {}) => {
  const { model, mode } = context
  let once = get(id, context, provider).includeOnce ?? false
  if (provider != null || model != null) once = loadOverrides()[id]?.includeOnce ?? once
  if (model != null && provider != null) once = loadOverrides().$providers[provider]?.[id]?.includeOnce ?? once
  if (model != null && mode != null) once = modelEdits(model)?.prompts?.[id]?.includeOnce ?? once
  return once
}
const includeOnce = (id, provider, context = {}) => supportsIncludeOnce(id, provider, context)
  && (overlays.resolve(context, provider).edits.get(id)?.includeOnce
    ?? selectedEdit(id, provider, context)?.includeOnce ?? defaultIncludeOnce(id, provider, context))
const supportsIncludeOncePerReference = id => id === 'kanbanReferences'
const defaultIncludeOncePerReference = (id, provider, { model, mode } = {}) => {
  if (!supportsIncludeOncePerReference(id)) return false
  let once = get(id).includeOncePerReference ?? true
  if (provider != null || model != null) once = loadOverrides()[id]?.includeOncePerReference ?? once
  if (model != null && provider != null) once = loadOverrides().$providers[provider]?.[id]?.includeOncePerReference ?? once
  if (model != null && mode != null) once = modelEdits(model)?.prompts?.[id]?.includeOncePerReference ?? once
  return once
}
const includeOncePerReference = (id, provider, context = {}) => supportsIncludeOncePerReference(id)
  && (selectedEdit(id, provider, context)?.includeOncePerReference ?? defaultIncludeOncePerReference(id, provider, context))
const defaultTriggerConditions = (id, provider, { model, mode } = {}) => {
  if (!supportsTriggerConditions(id)) return { onlyWhen: [], excludeWhen: [] }
  let conditions = get(id).triggerConditions ?? { onlyWhen: [], excludeWhen: [] }
  if (provider != null || model != null) conditions = loadOverrides()[id]?.triggerConditions ?? conditions
  if (model != null && provider != null) conditions = loadOverrides().$providers[provider]?.[id]?.triggerConditions ?? conditions
  if (model != null && mode != null) conditions = modelEdits(model)?.prompts?.[id]?.triggerConditions ?? conditions
  return conditions
}
const triggerConditions = (id, provider, context = {}) => supportsTriggerConditions(id)
  ? selectedEdit(id, provider, context)?.triggerConditions ?? defaultTriggerConditions(id, provider, context)
  : { onlyWhen: [], excludeWhen: [] }
const messageTypes = (id, provider, context = {}) =>
  overlays.resolve(context, provider).edits.get(id)?.messageTypes
    ?? selectedEdit(id, provider, context)?.messageTypes ?? defaultMessageTypes(id, provider, context)
const appliesTo = (id, provider, context = {}) =>
  overlays.resolve(context, provider).enabled(id) && messageTypes(id, provider, context).includes(context.messageType ?? 'user')
const resolvedText = (id, provider, context = {}) => {
  const overlay = overlays.resolve(context, provider)
  const entry = overlay.entries.get(id)
  if (!entry) throw new Error(`prompts: unknown prompt ${id}`)
  return editText(id, overlay.edits.get(id)) ?? editText(id, selectedEdit(id, provider, context)) ?? defaultText(id, provider, context)
}
const text = (id, provider, context = {}) => {
  const versionId = selectVersion(id, context)
  if (!overlays.resolve(context, provider).entries.has(versionId)) throw new Error(`prompts: unknown prompt ${versionId}`)
  return appliesTo(versionId, provider, context) ? resolvedText(versionId, provider, context) : ''
}
const render = (id, vars = {}, provider, context = {}) =>
  text(id, provider, context).replace(PLACEHOLDER, (_, key) => (vars[key] == null ? '' : String(vars[key])))
const renderWithProvenance = (id, vars = {}, provider, context = {}, metadata = {}) => {
  const provenance = require('../prompt/provenance')
  const template = text(id, provider, context)
  const parts = []
  let last = 0
  for (const match of template.matchAll(PLACEHOLDER)) {
    parts.push(provenance.section('system', `${id} instructions`, template.slice(last, match.index)))
    const value = vars[match[1]]
    if (value && Array.isArray(value.sections) && typeof value.text === 'string') {
      parts.push(...provenance.supplied(value.text, value).sections)
    } else parts.push(provenance.section('context', match[1], value))
    last = match.index + match[0].length
  }
  parts.push(provenance.section('system', `${id} instructions`, template.slice(last)))
  return provenance.assemble(parts.filter(part => part.text), metadata)
}
const focusWithProvenance = (focus, provider, context = {}, metadata) => focus
  ? renderWithProvenance('operatorFocus', { focus: require('../prompt/provenance').supplied(focus, metadata) }, provider, context)
  : ''
const focusBlock = (focus, provider, context = {}) => (focus ? render('operatorFocus', { focus }, provider, context) : '')
const directoryLines = (directories) => directories.map((dir) => `- ${JSON.stringify(dir)}`).join('\n')

const describe = ({ id, name, group, description, usedBy, vars, activation, applicableProviders }, provider, context = {}) => {
  const overlay = overlays.resolve(context, provider)
  const version = providerEntries(provider)?.get(id)
  const builtInTrigger = TRIGGERS.find((item) => item.id === id)
  const customTrigger = overlay.triggers.get(id)
  const trigger = builtInTrigger || customTrigger ? { ...builtInTrigger, ...customTrigger } : null
  const { model = null, mode = null } = context
  const edited = selectedEdit(id, provider, context) != null
  const inheritedModelEdit = model != null && mode != null && modelEdits(model)?.prompts?.[id] != null
  return {
    id, name, group, description, usedBy, vars, provider: provider ?? null, model, mode,
    applicableProviders: applicableProviders ?? [...providers.keys()],
    activation: trigger ? {
      ...activation, scope: trigger.scope,
      patterns: (trigger.patterns || []).map((pattern) => pattern.toString()),
    } : activation,
    exclusions: customTrigger?.excludePatterns !== undefined ? [{
      description: 'Plugin exclusion patterns', scope: customTrigger.scope,
      patterns: customTrigger.excludePatterns.map(pattern => pattern.toString()),
    }] : NEGATIVE_TRIGGERS.filter(trigger => trigger.id === id).map(trigger => ({
      description: trigger.description,
      scope: trigger.scope,
      patterns: (trigger.patterns ?? []).map(pattern => pattern.toString()),
    })),
    template: resolvedText(id, provider, context), defaultTemplate: defaultText(id, provider, context),
    messageTypes: messageTypes(id, provider, context), defaultMessageTypes: defaultMessageTypes(id, provider, context),
    supportsIncludeOnce: supportsIncludeOnce(id, provider, context),
    includeOnce: includeOnce(id, provider, context),
    defaultIncludeOnce: supportsIncludeOnce(id, provider, context)
      && (overlay.edits.get(id)?.includeOnce ?? defaultIncludeOnce(id, provider, context)),
    supportsIncludeOncePerReference: supportsIncludeOncePerReference(id),
    includeOncePerReference: includeOncePerReference(id, provider, context),
    defaultIncludeOncePerReference: defaultIncludeOncePerReference(id, provider, context),
    supportsTriggerConditions: supportsTriggerConditions(id),
    triggerConditions: triggerConditions(id, provider, context),
    defaultTriggerConditions: defaultTriggerConditions(id, provider, context),
    enabled: overlay.enabled(id), pluginSource: overlay.sources.get(id),
    pluginOverride: overlay.edits.get(id)?.template !== undefined || overlay.edits.get(id)?.messageTypes !== undefined
      || overlay.edits.get(id)?.includeOnce !== undefined,
    edited, builtIn: model == null && version != null,
    customized: model != null ? edited || inheritedModelEdit : provider != null && (version != null || edited),
  }
}
const list = (provider, context = {}) => {
  providerEntries(provider)
  validateScope(context)
  return [...overlays.resolve(context, provider).entries.values()].map((entry) => describe(entry, provider, context))
}

// Null resets only the selected scope. A model edit replaces inherited text;
// saving the inherited text still pins it across providers and later edits.
const setOverride = (id, template, provider, context = {}, types, once, conditions, oncePerReference) => {
  const definition = overlays.resolve(context, provider).entries.get(id)
  if (!definition) throw Object.assign(new Error(`prompts: unknown prompt ${id}`), { status: 404 })
  providerEntries(provider)
  validateScope(context)
  if (types !== undefined && !validMessageTypes(types)) throw badRequest('messageTypes must contain only user or agent')
  if (once !== undefined && typeof once !== 'boolean') throw badRequest('includeOnce must be a boolean')
  if (once === true && !supportsIncludeOnce(id, provider, context)) throw badRequest('includeOnce is only supported for instruction inserts')
  if (oncePerReference !== undefined && typeof oncePerReference !== 'boolean') throw badRequest('includeOncePerReference must be a boolean')
  if (oncePerReference !== undefined && !supportsIncludeOncePerReference(id)) throw badRequest('includeOncePerReference is only supported for kanbanReferences')
  if (conditions !== undefined && !supportsTriggerConditions(id)) throw badRequest('triggerConditions is only supported for built-in first-message prompts and triggers')
  if (conditions !== undefined && !validTriggerConditions(conditions)) throw badRequest('triggerConditions must contain exactly onlyWhen and excludeWhen arrays of known trigger ids with no overlap')
  const { model, mode } = context
  const stored = loadOverrides()
  const next = { ...stored, $providers: { ...stored.$providers }, $models: { ...stored.$models } }
  if (provider != null) next.$providers[provider] = { ...next.$providers[provider] }
  let target = provider == null ? next : next.$providers[provider]
  if (model != null) {
    const previous = modelEdits(model)
    const entry = { prompts: { ...previous?.prompts }, modes: { ...previous?.modes } }
    next.$models[model] = entry
    if (mode != null) entry.modes[mode] = { ...own(entry.modes, mode) }
    target = mode == null ? entry.prompts : entry.modes[mode]
  }
  if (template === null) {
    delete target[id]
  } else {
    if (template !== undefined && typeof template !== 'string') throw badRequest('template must be a string')
    if (template === undefined && types === undefined && once === undefined && conditions === undefined && oncePerReference === undefined) throw badRequest('template, messageTypes, includeOnce, includeOncePerReference or triggerConditions is required')
    const declared = new Set(definition.vars.map((item) => item.name))
    const undeclared = placeholders(template ?? '').filter((name) => !declared.has(name))
    if (undeclared.length) throw badRequest(`unknown vars ${undeclared.map((name) => `{{${name}}}`).join(', ')}`)
    const nextTemplate = template === undefined ? editText(id, target[id])
      : model == null && template === defaultText(id, provider, context) ? undefined : template
    const nextTypes = types === undefined ? target[id]?.messageTypes : ['user', 'agent'].filter(type => types.includes(type))
    const nextOnce = once === undefined ? target[id]?.includeOnce : once
    const nextOncePerReference = oncePerReference === undefined ? target[id]?.includeOncePerReference : oncePerReference
    const nextConditions = conditions === undefined ? target[id]?.triggerConditions
      : { onlyWhen: [...conditions.onlyWhen], excludeWhen: [...conditions.excludeWhen] }
    if (nextTypes !== undefined || nextOnce !== undefined || nextConditions !== undefined || nextOncePerReference !== undefined) target[id] = {
      ...(nextTemplate === undefined ? {} : { template: nextTemplate }),
      ...(nextTypes === undefined ? {} : { messageTypes: nextTypes }),
      ...(nextOnce === undefined ? {} : { includeOnce: nextOnce }),
      ...(nextOncePerReference === undefined ? {} : { includeOncePerReference: nextOncePerReference }),
      ...(nextConditions === undefined ? {} : { triggerConditions: nextConditions }),
    }
    else if (nextTemplate !== undefined) target[id] = nextTemplate
    else delete target[id]
  }
  if (model != null) {
    const entry = next.$models[model]
    if (mode != null && !Object.keys(entry.modes[mode]).length) delete entry.modes[mode]
    if (!Object.keys(entry.prompts).length && !Object.keys(entry.modes).length) delete next.$models[model]
  }
  writeJson(paths.promptsFile(config.writeDir), next)
  overrides = next
  return describe(definition, provider, context)
}

const modelScopes = (catalog = {}) => {
  const entries = new Map()
  for (const provider of providers.keys()) {
    for (const model of Array.isArray(catalog[provider]) ? catalog[provider] : []) {
      if (!validModel(model.id)) continue
      if (!entries.has(model.id)) entries.set(model.id, { id: model.id, providers: [] })
      const entry = entries.get(model.id)
      if (!entry.providers.includes(provider)) entry.providers.push(provider)
    }
  }
  for (const id of Object.keys(loadOverrides().$models)) {
    if (!entries.has(id)) entries.set(id, { id, providers: [] })
  }
  return [...entries.values()].sort((a, b) => a.id.localeCompare(b.id))
}
const savedModes = () => [...new Set(Object.values(loadOverrides().$models).flatMap((entry) => Object.keys(entry.modes)))]

module.exports = { get, selectVersion, text, render, renderWithProvenance, focusWithProvenance, focusBlock, directoryLines, list, setOverride, registerProvider, modelScopes, savedModes, appliesTo, messageTypes, includeOnce, supportsIncludeOncePerReference, includeOncePerReference, defaultIncludeOncePerReference, triggerConditions, triggerOptions }
