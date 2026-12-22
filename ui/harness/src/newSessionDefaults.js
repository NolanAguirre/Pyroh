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
