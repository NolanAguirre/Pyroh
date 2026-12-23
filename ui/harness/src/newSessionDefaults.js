import { sessionModelOptions } from 'component-library'
import { splitId } from './common/serviceRoutes'

export const DEFAULT_PROVIDER = 'codex'
export const DEFAULT_CODEX_SETTINGS = { reasoningEffort: 'high', sandbox: 'danger-full-access', approvalPolicy: 'never', webSearch: 'cached' }
export const DEFAULT_GROK_SETTINGS = { reasoningEffort: '' }
export const DEFAULT_CLAUDE_SETTINGS = { reasoningEffort: '', permissionMode: 'bypassPermissions' }

export const defaultSessionModel = (provider) => {
  const models = provider?.models || []
  const preferred = provider?.id === 'cursor'
    ? models.find(model => model.id === 'grok-4.7')
    : models.find(model => model.isDefault)
  return preferred || models[0]
}

export const providerSessionDefaults = (context, provider, catalog = []) => {
  if (context?.providers?.[provider]) return context.providers[provider]
  if (context?.provider === provider) return context
  const models = catalog.find(item => item.id === provider)?.models || []
  const model = models.find(item => item.isDefault) || models[0]
  return { provider, model: model?.id || null,
    ...(provider === 'codex' ? { codex: { ...DEFAULT_CODEX_SETTINGS, reasoningEffort: model?.defaultReasoningEffort || '' } } : {}),
    ...(provider === 'grok' ? { grok: { ...DEFAULT_GROK_SETTINGS, reasoningEffort: model?.defaultReasoningEffort || '' } } : {}),
    ...(provider === 'claude' ? { claude: { ...DEFAULT_CLAUDE_SETTINGS, reasoningEffort: model?.defaultReasoningEffort || '' } } : {}),
  }
}

export const sessionFormDefaults = (config, workspaceId, providers, overrides) => {
  const context = config?.harness
  const provider = overrides.provider || context?.provider || DEFAULT_PROVIDER
  const globalPreset = providerSessionDefaults(context, provider, providers)
  const workspacePreset = config?.workspaces?.[splitId(workspaceId).id]?.[provider]
  const base = workspacePreset || globalPreset
  const explicitModel = Object.hasOwn(overrides, 'model')
  const model = explicitModel ? overrides.model ?? null : base.model
  // A workspace preset owns all settings for its starting model, even on re-selection.
  const useModel = explicitModel && model && model !== workspacePreset?.model && Object.hasOwn(globalPreset.models || {}, model)
  const source = useModel ? 'model' : workspacePreset ? 'workspace' : 'global'
  const options = useModel ? sessionModelOptions(globalPreset, model)
    : model === base.model ? base[provider] : sessionModelOptions(base, model)
  const edited = Object.entries(overrides[provider] || {}).some(([key, value]) => value !== (options?.[key] ?? ''))
  return { provider, model, options, source, edited, workspacePreset, globalPreset }
}

export const defaultSessionOptions = (providers) => {
  const provider = providers.find((item) => item.id === DEFAULT_PROVIDER) || providers[0]
  return {
    provider: provider?.id || DEFAULT_PROVIDER,
    model: provider?.models?.[0]?.id || null,
    ...(provider?.id === 'codex' ? { codex: { ...DEFAULT_CODEX_SETTINGS } } : {}),
    ...(provider?.id === 'grok' ? { grok: { ...DEFAULT_GROK_SETTINGS } } : {}),
    ...(provider?.id === 'claude' ? { claude: { ...DEFAULT_CLAUDE_SETTINGS } } : {}),
  }
}
