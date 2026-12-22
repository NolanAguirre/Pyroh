export const REASONING_EFFORTS = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'XHigh' },
]

export const API_KEY_PROVIDERS = {
  openrouter: { name: 'OpenRouter', key: 'OPENROUTER_API_KEY', service: 'Chat' },
  venice: { name: 'Venice', key: 'VENICE_API_KEY', service: 'Venice' },
}

// Saved models may be absent from the current catalog.
export const modelProvider = (modelId, model) => {
  for (const provider of Object.keys(API_KEY_PROVIDERS)) {
    if (model?.provider === provider || modelId?.startsWith(`${provider}:`)) return provider
  }
  if (model?.provider === 'claude' || modelId?.startsWith('claude:')) return 'claude'
  return 'openai'
}

export const getReasoningSelection = (model, modelId, effort) => {
  const provider = modelProvider(modelId, model)
  // Keep the stored preference for other models when this one ignores effort.
  if (API_KEY_PROVIDERS[provider] && model?.supports_reasoning_effort === false) {
    return { reasoningEfforts: [], effortAvailable: true }
  }
  let reasoningEfforts = REASONING_EFFORTS.filter(item => {
    if (Array.isArray(model?.reasoning_efforts)) return model.reasoning_efforts.includes(item.id)
    return provider === 'openai' || item.id !== 'xhigh'
  })
  if (model?.provider === 'claude' && model.supports_reasoning_effort === false) {
    reasoningEfforts = REASONING_EFFORTS.map(item => ({ ...item, name: `${item.name} (not used by this model)` }))
  }
  return { reasoningEfforts, effortAvailable: reasoningEfforts.some(item => item.id === effort) }
}

export const effortForModelChange = (models, modelId, effort, inheritedEffort) => {
  const model = models.find(item => item.id === modelId)
  if (modelProvider(modelId, model) !== 'venice') return effort
  const { reasoningEfforts, effortAvailable } = getReasoningSelection(model, modelId, effort || inheritedEffort)
  if (effortAvailable) return effort
  return reasoningEfforts.find(item => item.id === 'high')?.id || reasoningEfforts[0]?.id || effort
}

export const modelOptions = (models, selectedId) => {
  return [
    ...(selectedId && !models.some(item => item.id === selectedId) ? [{ value: selectedId, displayValue: `${selectedId} (unavailable)`, searchValue: selectedId }] : []),
    ...models.map(item => ({ value: item.id, displayValue: item.name, searchValue: `${item.name} ${item.id}` })),
  ]
}

export const settingsPath = (accountId, workspaceId) => {
  const query = new URLSearchParams({ account_id: accountId, workspace_id: workspaceId || '' })
  return `/settings?${query}`
}
