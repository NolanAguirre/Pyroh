export const REASONING_EFFORTS = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'XHigh' },
]

// Saved models may be absent from the current catalog.
export const modelProvider = (modelId, model) => {
  if (model?.provider === 'openrouter' || modelId?.startsWith('openrouter:')) return 'openrouter'
  if (model?.provider === 'claude' || modelId?.startsWith('claude:')) return 'claude'
  return 'openai'
}

export const getReasoningSelection = (model, modelId, effort) => {
  const provider = modelProvider(modelId, model)
  // Keep the stored preference for other models when this one ignores effort.
  if (provider === 'openrouter' && model?.supports_reasoning_effort === false) {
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
