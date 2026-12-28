import type { CoreMode, GitEvent, GitHandlers, ModeSurface, ModelSettingDefinition, ModelSettingValue, PhasePipeline, PluginDefinition, PluginManifest, PluginMode, PromptDocument, PromptOverlay, PromptProvenance, RunOptions, SavedModeDescriptor } from './types'

export const SDK_VERSION = 1 as const
export const CORE_MODES: readonly CoreMode[] = ['agent', 'ask', 'plan']
export const MODE_SURFACES: readonly ModeSurface[] = ['session', 'kanban-epic', 'panel']
export const GIT_EVENTS: readonly GitEvent[] = [
  'pre-add', 'post-add', 'pre-commit', 'post-commit', 'pre-push', 'post-push',
  'pre-pull', 'post-pull', 'pre-merge', 'post-merge', 'pre-rebase', 'post-rebase',
  'post-rewrite', 'pre-checkout', 'post-checkout', 'pre-branch', 'post-branch',
]
export const BOOLEAN_MODE_FIELDS = ['terse', 'delegationEligible', 'promptOptional', 'newSession', 'autoName', 'snapshot', 'savePlan', 'steerable'] as const
const ID = /^[a-z0-9][a-z0-9-]*$/
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
export const validationError = (message: string): Error & { status: number } => Object.assign(new Error(message), { status: 400 })
export const record = (value: unknown, name: string): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw validationError(`${name} must be an object`)
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) throw validationError(`${name} must be a plain object`)
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (typeof key !== 'string' || UNSAFE_KEYS.has(key) || !descriptor || !('value' in descriptor) || !descriptor.enumerable) throw validationError(`${name} contains an unsafe field`)
  }
  return value as Record<string, unknown>
}
const string = (value: unknown, name: string, nonempty = false): string => {
  if (typeof value !== 'string' || (nonempty && !value)) throw validationError(`${name} must be ${nonempty ? 'a nonempty' : 'a'} string`)
  return value
}
const id = (value: unknown, name: string): string => {
  const result = string(value, name, true)
  if (!ID.test(result) || UNSAFE_KEYS.has(result)) throw validationError(`${name} must be a lowercase mode/plugin id`)
  return result
}
export const validateModelSettingValue = (value: unknown): ModelSettingValue => {
  const input = record(value, 'model setting value')
  const allowed = ['provider', 'model', 'codex', 'grok', 'claude']
  for (const key of Object.keys(input)) if (!allowed.includes(key)) throw validationError(`unknown model setting value field: ${key}`)
  if (input.model === 'inherit') {
    if (Object.keys(input).length !== 1) throw validationError('inherit model setting must contain only model')
    return value as ModelSettingValue
  }
  string(input.provider, 'model setting provider', true)
  if (input.model !== null) string(input.model, 'model setting model', true)
  for (const key of ['codex', 'grok', 'claude']) {
    if (input[key] !== undefined) validateJson(record(input[key], `model setting ${key}`), `model setting ${key}`)
  }
  return value as ModelSettingValue
}
export const validateModelSettings = (value: unknown): ModelSettingDefinition[] => {
  if (!Array.isArray(value)) throw validationError('plugin.modelSettings must be an array')
  const seen = new Set<string>()
  for (const item of value) {
    const input = record(item, 'model setting definition')
    const allowed = ['id', 'label', 'description', 'group', 'allowInherit', 'mode', 'default']
    for (const key of Object.keys(input)) if (!allowed.includes(key)) throw validationError(`unknown model setting definition field: ${key}`)
    const settingId = id(input.id, 'model setting id')
    if (seen.has(settingId)) throw validationError(`duplicate model setting id: ${settingId}`)
    seen.add(settingId)
    string(input.label, `${settingId}.label`, true)
    for (const key of ['description', 'group']) if (input[key] !== undefined) string(input[key], `${settingId}.${key}`)
    if (typeof input.allowInherit !== 'boolean') throw validationError(`${settingId}.allowInherit must be a boolean`)
    if (input.mode !== undefined && !CORE_MODES.includes(input.mode as CoreMode)) throw validationError(`${settingId}.mode must be a core mode`)
    const defaultValue = validateModelSettingValue(input.default)
    if (defaultValue.model === 'inherit' && !input.allowInherit) throw validationError(`${settingId} does not allow inherit`)
  }
  return value as ModelSettingDefinition[]
}
export const validatePromptProvenance = (value: unknown): PromptProvenance => {
  const input = record(value, 'promptProvenance')
  if (!Array.isArray(input.sections)) throw validationError('promptProvenance.sections must be an array')
  for (const section of input.sections) {
    const item = record(section, 'prompt section')
    if (!['system', 'user', 'rewritten', 'context'].includes(String(item.kind))) throw validationError('invalid prompt section kind')
    string(item.label, 'prompt section label')
    string(item.text, 'prompt section text')
  }
  for (const key of ['text', 'originalText', 'rewrittenText', 'userItemId']) {
    if (input[key] !== undefined) string(input[key], `promptProvenance.${key}`)
  }
  for (const key of ['speechToText', 'speechRewritten']) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') throw validationError(`promptProvenance.${key} must be a boolean`)
  }
  if (input.messageType !== undefined && input.messageType !== 'user' && input.messageType !== 'agent') throw validationError('invalid promptProvenance.messageType')
  return value as PromptProvenance
}
export const validatePromptDocument = (value: unknown): PromptDocument => {
  const result = validatePromptProvenance(value)
  string(result.text, 'prompt document text')
  if (result.sections.map(section => section.text).join('') !== result.text) throw validationError('prompt document sections must match its text')
  return result as PromptDocument
}
export const normalizeRunOptions = (value: unknown = {}): RunOptions => {
  const input = record(value, 'run options')
  const allowed = ['mode', 'prompt', 'images', 'provider', 'model', 'codex', 'grok', 'claude', 'targetMode', 'runAfterSessionId', 'forkRetryKey', 'promptProvenance']
  for (const key of Object.keys(input)) if (!allowed.includes(key)) throw validationError(`unknown run option: ${key}`)
  const output: RunOptions = {}
  for (const provider of ['codex', 'grok', 'claude'] as const) {
    if (input[provider] === undefined) continue
    const options = record(input[provider], `run options.${provider}`)
    validateJson(options, `run options.${provider}`)
    const normalizers = {
      codex: require('../agents/providers/codexOptions').normalizeCodexOptions,
      grok: require('../agents/providers/grokOptions').normalizeGrokOptions,
      claude: require('../agents/providers/claudeOptions').normalizeClaudeOptions,
    }
    try {
      normalizers[provider](options)
      output[provider] = { ...options } as NonNullable<RunOptions[typeof provider]>
    }
    catch (error) { throw validationError(error instanceof Error ? error.message : String(error)) }
  }
  for (const key of ['mode', 'prompt', 'provider', 'model', 'targetMode', 'runAfterSessionId', 'forkRetryKey'] as const) {
    if (input[key] !== undefined) output[key] = input[key] === null ? null : string(input[key], `run options.${key}`)
  }
  if (input.promptProvenance !== undefined) output.promptProvenance = input.promptProvenance === null ? null : validatePromptProvenance(input.promptProvenance)
  if (input.images !== undefined) {
    if (!Array.isArray(input.images) || input.images.length > 5) throw validationError('images must be an array of at most 5 attachments')
    output.images = input.images.map(value => {
      const image = record(value, 'image')
      return { id: string(image.id, 'image.id', true), sessionId: string(image.sessionId, 'image.sessionId', true) }
    })
  }
  return output
}
export const validateManifest = (value: unknown): PluginManifest => {
  const input = record(value, 'plugin manifest')
  id(input.id, 'plugin manifest.id')
  string(input.version, 'plugin manifest.version', true)
  if (input.sdkVersion !== SDK_VERSION) throw validationError(`plugin manifest.sdkVersion must be ${SDK_VERSION}`)
  return value as PluginManifest
}
export const validatePipeline = (value: unknown): PhasePipeline => {
  const input = record(value, 'pipeline')
  const seen = new Set<string>()
  for (const key of ['once', 'eachPhase']) {
    const steps = input[key]
    if (!Array.isArray(steps)) throw validationError(`pipeline.${key} must be an array`)
    for (const value of steps) {
      const step = record(value, 'pipeline step')
      const stepId = id(step.id, 'pipeline step.id')
      if (step.modelSetting !== undefined) id(step.modelSetting, `${stepId}.modelSetting`)
      if (seen.has(stepId)) throw validationError(`duplicate pipeline step: ${stepId}`)
      seen.add(stepId)
      if (!CORE_MODES.includes(step.agentMode as CoreMode)) throw validationError(`${stepId}: invalid agentMode`)
      string(step.promptKey, `${stepId}.promptKey`, true)
      if (step.label !== undefined) string(step.label, `${stepId}.label`, true)
      if (step.requiresPlan !== undefined && typeof step.requiresPlan !== 'boolean') throw validationError(`${stepId}.requiresPlan must be a boolean`)
      if (step.write !== undefined) {
        const filename = string(step.write, `${stepId}.write`, true)
        if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(filename)) throw validationError(`${stepId}.write must be a filename`)
        if (filename === `${stepId}.json` || filename === `${stepId}.prompt.txt`) throw validationError(`${stepId}.write conflicts with its step record`)
      }
      if (step.parse !== undefined && typeof step.parse !== 'function') throw validationError(`${stepId}.parse must be a function`)
      if (step.outputSchema !== undefined) validateJson(record(step.outputSchema, `${stepId}.outputSchema`), `${stepId}.outputSchema`)
    }
  }
  return value as PhasePipeline
}
export const validateJson = (value: unknown, name: string, seen = new Set<object>()): void => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return
  if (typeof value !== 'object' || !value || seen.has(value)) throw validationError(`${name} must contain JSON values`)
  seen.add(value)
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) throw validationError(`${name} must contain plain arrays`)
    for (const key of Reflect.ownKeys(value)) {
      if (key === 'length') continue
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (typeof key !== 'string' || !/^(0|[1-9][0-9]*)$/.test(key) || !descriptor || !('value' in descriptor)) throw validationError(`${name} contains an unsafe array field`)
    }
    if (Object.keys(value).length !== value.length) throw validationError(`${name} must not contain sparse arrays`)
  } else record(value, name)
  for (const item of Object.values(value)) validateJson(item, name, seen)
  seen.delete(value)
}
const closedRecord = (value: unknown, path: string, fields: string[]) => {
  const input = record(value, path)
  for (const key of Object.keys(input)) {
    if (!fields.includes(key)) throw validationError(`unknown ${path} field: ${key}`)
  }
  return input
}
const agentToolKey = (value: unknown, path: string): string => {
  const key = string(value, path, true)
  if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(key) || UNSAFE_KEYS.has(key) || Object.hasOwn(Object.prototype, key)) {
    throw validationError(`${path} must be a safe identifier`)
  }
  return key
}
const validateAgentToolSchema = (value: unknown, path: string): void => {
  const schema = closedRecord(value, path, ['type', 'properties', 'required', 'additionalProperties'])
  if (schema.type !== 'object' || schema.additionalProperties !== false) {
    throw validationError(`${path} must have type object and additionalProperties false`)
  }
  const properties = record(schema.properties, `${path}.properties`)
  for (const [key, declaration] of Object.entries(properties)) {
    agentToolKey(key, `${path} property name`)
    const field = `${path}.properties.${key}`
    const property = closedRecord(declaration, field, ['type', 'description', 'minLength', 'maxLength'])
    if (property.type !== 'string') throw validationError(`${field}.type must be string`)
    if (property.description !== undefined) string(property.description, `${field}.description`)
    for (const bound of ['minLength', 'maxLength']) {
      const length = property[bound]
      if (length !== undefined && (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0)) {
        throw validationError(`${field}.${bound} must be a nonnegative safe integer`)
      }
    }
    if (typeof property.minLength === 'number' && typeof property.maxLength === 'number' && property.minLength > property.maxLength) {
      throw validationError(`${field}.minLength exceeds maxLength`)
    }
  }
  if (!Array.isArray(schema.required)) throw validationError(`${path}.required must be an array of property names`)
  const required = new Set<string>()
  for (const key of schema.required) {
    if (typeof key !== 'string' || !Object.hasOwn(properties, key)) throw validationError(`${path}.required must name declared properties`)
    if (required.has(key)) throw validationError(`${path}.required repeats ${key}`)
    required.add(key)
  }
}
const validateAgentTools = (value: unknown, mode: string): void => {
  const path = `${mode}.agentTools`
  if (!Array.isArray(value)) throw validationError(`${path} must be an array`)
  validateJson(value, path)
  const seen = new Set<string>()
  const prefix = `${mode}_`
  for (const [index, declaration] of value.entries()) {
    const field = `${path}[${index}]`
    const tool = closedRecord(declaration, field, ['name', 'description', 'inputSchema', 'operation'])
    const name = string(tool.name, `${field}.name`, true)
    if (!name.startsWith(prefix) || !/^[a-z0-9][a-z0-9_-]*$/.test(name.slice(prefix.length))) {
      throw validationError(`${field}.name must start with ${prefix} followed by a lowercase tool id`)
    }
    if (seen.has(name)) throw validationError(`duplicate agent tool name: ${name}`)
    seen.add(name)
    if (!string(tool.description, `${name}.description`).trim()) throw validationError(`${name}.description must not be blank`)
    agentToolKey(tool.operation, `${name}.operation`)
    validateAgentToolSchema(tool.inputSchema, `${name}.inputSchema`)
  }
}
const validateBehavior = (input: Record<string, unknown>): void => {
  for (const key of BOOLEAN_MODE_FIELDS) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') throw validationError(`${input.id}: ${key} must be a boolean`)
  }
  if (input.tools !== undefined && (!Array.isArray(input.tools) || input.tools.some(tool => typeof tool !== 'string' || !tool))) throw validationError(`${input.id}: tools must be an array of ids`)
}
export const validateMode = (value: unknown): PluginMode => {
  const input = record(value, 'mode')
  const modeId = id(input.id, 'mode.id')
  if (Object.hasOwn(input, 'cycle')) throw validationError(`${input.id}: .cycle is no longer supported; migrate to createRuntime and keep cycle types inside the plugin`)
  if (input.modelSetting !== undefined) id(input.modelSetting, `${input.id}.modelSetting`)
  if (input.base !== undefined && !CORE_MODES.includes(input.base as CoreMode)) throw validationError(`${input.id}: base must be one of ${CORE_MODES.join(', ')}`)
  validateBehavior(input)
  if (input.interaction !== undefined && !['turn', 'continuation', 'fork', 'transfer'].includes(String(input.interaction))) throw validationError(`${input.id}: invalid interaction`)
  for (const key of ['label', 'hint', 'sessionName', 'sendLabel', 'placeholder']) {
    if (input[key] != null) string(input[key], `${input.id}.${key}`)
  }
  if (input.surfaces !== undefined && (!Array.isArray(input.surfaces) || !input.surfaces.length || input.surfaces.some(surface => !MODE_SURFACES.includes(surface as ModeSurface)))) {
    throw validationError(`${input.id}: surfaces must be a nonempty array of ${MODE_SURFACES.join(', ')}`)
  }
  if (input.instructions != null && typeof input.instructions !== 'string' && typeof input.instructions !== 'function') throw validationError(`${input.id}: instructions must be a string or function`)
  for (const key of ['buildPrompt', 'onComplete', 'launch', 'createRuntime']) {
    if (input[key] != null && typeof input[key] !== 'function') throw validationError(`${input.id}: ${key} must be a function`)
  }
  if (input.agentTools !== undefined) {
    if (typeof input.createRuntime !== 'function') throw validationError(`${modeId}: agentTools requires createRuntime`)
    validateAgentTools(input.agentTools, modeId)
  }
  if (input.analytics !== undefined) {
    const analytics = record(input.analytics, 'analytics')
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(String(input.id)) || input.id === 'session') {
      throw validationError('An analytics mode id must be a group type')
    }
    for (const key of Object.keys(analytics)) {
      if (!['version', 'report'].includes(key)) throw validationError(`unknown analytics field: ${key}`)
    }
    if (analytics.version !== 1 || typeof analytics.report !== 'function') {
      throw validationError('analytics requires version 1 and a report callback')
    }
  }
  if (input.workflow !== undefined) {
    const workflow = record(input.workflow, 'workflow')
    for (const key of Object.keys(workflow)) if (!['prepare', 'execute'].includes(key)) throw validationError(`unknown workflow field: ${key}`)
    if (typeof workflow.execute !== 'function') throw validationError('workflow.execute must be a function')
    if (workflow.prepare !== undefined && typeof workflow.prepare !== 'function') throw validationError('workflow.prepare must be a function')
  }
  if ([input.workflow, input.createRuntime, input.pipeline, input.launch].filter(Boolean).length > 1) {
    throw validationError(`${input.id}: workflow, createRuntime, pipeline and launch are mutually exclusive`)
  }
  if (input.pipeline !== undefined) validatePipeline(input.pipeline)
  if (input.pipeline && input.launch) throw validationError(`${input.id}: pipeline and launch cannot be combined`)
  return value as PluginMode
}
export const validateGitHandlers = (value: unknown): GitHandlers => {
  const handlers = record(value, 'plugin.git')
  for (const [event, handler] of Object.entries(handlers)) {
    if (!GIT_EVENTS.includes(event as GitEvent)) throw validationError(`unknown Git event: ${event}`)
    if (typeof handler !== 'function') throw validationError(`plugin.git.${event} must be a callback`)
  }
  return value as GitHandlers
}
const validatePublicApi = (value: unknown): void => {
  for (const [name, declaration] of Object.entries(record(value, 'plugin.publicApi'))) {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name)) throw validationError(`invalid public method name: ${name}`)
    const path = `plugin.publicApi.${name}`
    const method = record(declaration, path)
    for (const key of Object.keys(method)) {
      if (!['mode', 'signature', 'handler'].includes(key)) throw validationError(`unknown ${path} field: ${key}`)
    }
    id(method.mode, `${path}.mode`)
    if (!string(method.signature, `${path}.signature`).trim()) throw validationError(`${path}.signature must not be blank`)
    if (typeof method.handler !== 'function') throw validationError(`${path}.handler must be a function`)
  }
}
export const validatePlugin = (value: unknown): PluginDefinition => {
  const input = record(value, 'plugin')
  if (Object.hasOwn(input, 'workspaceId') && (typeof input.workspaceId !== 'string' || !/^w_[a-zA-Z0-9_]+$/.test(input.workspaceId))) {
    throw validationError('plugin.workspaceId must be a local Harness workspace ID')
  }
  if (Object.hasOwn(input, 'workspaceName')) {
    if (Object.hasOwn(input, 'workspaceId')) throw validationError('Specify only one of plugin.workspaceId and plugin.workspaceName')
    if (typeof input.workspaceName !== 'string' || !input.workspaceName.trim() || input.workspaceName !== input.workspaceName.trim()) {
      throw validationError('plugin.workspaceName must be a nonempty name without leading or trailing whitespace')
    }
  }
  if (input.manifest !== undefined) validateManifest(input.manifest)
  if (input.publicApi !== undefined) validatePublicApi(input.publicApi)
  if (input.git !== undefined) validateGitHandlers(input.git)
  if (input.modelSettings !== undefined) {
    validateModelSettings(input.modelSettings)
    if (!input.manifest) throw validationError('plugin.modelSettings requires a manifest')
  }
  if (input.mcpServices !== undefined) {
    require('../registry/mcpValidation').services(input.mcpServices)
    if (!input.manifest) throw validationError('plugin.mcpServices requires a manifest')
    if (['harness', 'user'].includes((input.manifest as PluginManifest).id)) throw validationError('Reserved MCP plugin namespace')
  }
  if (input.getModes !== undefined && typeof input.getModes !== 'function') throw validationError('plugin.getModes must be a function')
  if (input.getPrompts !== undefined && typeof input.getPrompts !== 'function') throw validationError('plugin.getPrompts must be a function')
  if (input.prompts !== undefined) validatePromptOverlay(input.prompts)
  if (input.policy !== undefined && typeof input.policy !== 'function') throw validationError('plugin.policy must be a function')
  return value as PluginDefinition
}
export const validatePromptOverlay = (value: unknown): PromptOverlay => {
  const input = record(value, 'prompt overlay')
  if (typeof input.then === 'function') throw validationError('getPrompts must return an overlay synchronously')
  const allowed = ['include', 'exclude', 'templates', 'triggers', 'rewritePrompt']
  for (const key of Object.keys(input)) if (!allowed.includes(key)) throw validationError(`unknown prompt overlay field: ${key}`)
  for (const key of ['include', 'exclude']) {
    if (input[key] !== undefined && (!Array.isArray(input[key]) || input[key].some(item => typeof item !== 'string' || !item))) throw validationError(`prompts.${key} must be an array of prompt ids`)
  }
  if (input.rewritePrompt !== undefined && typeof input.rewritePrompt !== 'function') throw validationError('prompts.rewritePrompt must be a function')
  if (input.templates !== undefined) {
    for (const [key, value] of Object.entries(record(input.templates, 'prompts.templates'))) {
      if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(key)) throw validationError(`invalid prompt id: ${key}`)
      if (typeof value === 'string') continue
      const template = record(value, `prompts.templates.${key}`)
      for (const field of Object.keys(template)) if (!['template', 'name', 'group', 'description', 'usedBy', 'vars', 'activation', 'applicableProviders', 'firstMessage', 'includeOnce', 'messageTypes'].includes(field)) throw validationError(`unknown prompt template field: ${field}`)
      for (const field of ['template', 'name', 'group', 'description']) if (template[field] !== undefined) string(template[field], `${key}.${field}`)
      for (const field of ['usedBy', 'applicableProviders']) {
        if (template[field] !== undefined && (!Array.isArray(template[field]) || template[field].some(item => typeof item !== 'string' || !item))) throw validationError(`${key}.${field} must be an array of strings`)
      }
      if (template.vars !== undefined) {
        if (!Array.isArray(template.vars)) throw validationError(`${key}.vars must be an array`)
        const seen = new Set<string>()
        for (const value of template.vars) {
          const variable = record(value, `${key}.vars`)
          for (const field of Object.keys(variable)) if (!['name', 'description'].includes(field)) throw validationError(`unknown prompt variable field: ${field}`)
          const name = string(variable.name, `${key}.vars.name`, true)
          if (!/^\w+$/.test(name) || seen.has(name)) throw validationError(`${key}: invalid or duplicate prompt variable ${name}`)
          seen.add(name)
          string(variable.description, `${key}.vars.description`)
        }
      }
      if (template.activation !== undefined) {
        const activation = record(template.activation, `${key}.activation`)
        for (const field of Object.keys(activation)) if (!['kind', 'condition'].includes(field)) throw validationError(`unknown prompt activation field: ${field}`)
        string(activation.kind, `${key}.activation.kind`, true)
        string(activation.condition, `${key}.activation.condition`)
      }
      for (const field of ['firstMessage', 'includeOnce']) if (template[field] !== undefined && typeof template[field] !== 'boolean') throw validationError(`${key}.${field} must be a boolean`)
      if (template.messageTypes !== undefined && (!Array.isArray(template.messageTypes) || template.messageTypes.some(type => type !== 'user' && type !== 'agent'))) throw validationError(`${key}.messageTypes must contain only user or agent`)
    }
  }
  if (input.triggers !== undefined) {
    for (const [key, value] of Object.entries(record(input.triggers, 'prompts.triggers'))) {
      const trigger = record(value, `prompts.triggers.${key}`)
      for (const field of Object.keys(trigger)) if (!['patterns', 'excludePatterns', 'scope', 'mcpServices'].includes(field)) throw validationError(`unknown prompt trigger field: ${field}`)
      if (trigger.mcpServices !== undefined) require('../registry/mcpValidation').strings(trigger.mcpServices, 'mcpServices', require('../registry/mcpValidation').reference)
      if (trigger.scope !== undefined && trigger.scope !== 'first' && trigger.scope !== 'message') throw validationError(`${key}.scope must be first or message`)
      for (const field of ['patterns', 'excludePatterns']) {
        if (trigger[field] !== undefined && (!Array.isArray(trigger[field]) || trigger[field].some(pattern => !(pattern instanceof RegExp)))) throw validationError(`${key}.${field} must be an array of regular expressions`)
      }
    }
  }
  return value as PromptOverlay
}
export const definePlugin = <T extends PluginDefinition>(plugin: T): T => {
  validatePlugin(plugin)
  return plugin
}
export const validateSavedDescriptor = (value: unknown): SavedModeDescriptor => {
  const input = record(value, 'saved mode descriptor')
  id(input.id, 'saved mode descriptor.id')
  if (input.modelSetting !== undefined) {
    const parts = string(input.modelSetting, 'saved mode descriptor.modelSetting', true).split(':')
    if (parts.length !== 2) throw validationError('saved mode descriptor.modelSetting must be a registry id')
    for (const part of parts) id(part, 'saved mode descriptor.modelSetting')
  }
  if (input.sourceSessionId !== undefined) string(input.sourceSessionId, 'saved mode descriptor.sourceSessionId', true)
  if (!CORE_MODES.includes(input.base as CoreMode)) throw validationError('saved mode descriptor.base must be a core mode')
  validateBehavior(input)
  if (input.instructions != null) string(input.instructions, 'saved mode descriptor.instructions')
  if (input.kind !== undefined && input.kind !== 'plugin' && input.kind !== 'workflow') throw validationError('invalid saved mode descriptor.kind')
  if (input.manifest !== undefined) validateManifest(input.manifest)
  if (input.options !== undefined) normalizeRunOptions(input.options)
  validateJson(input, 'saved mode descriptor')
  return value as SavedModeDescriptor
}
export const validatePluginManifest = validateManifest
export const validateModeDefinition = validateMode
export const validateSavedModeDescriptor = validateSavedDescriptor
