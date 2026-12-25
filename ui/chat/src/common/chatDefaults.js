const standardEfforts = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'XHigh' },
]

export const REASONING_EFFORTS = [
  { id: 'none', name: 'None' },
  ...standardEfforts,
  { id: 'max', name: 'Max' },
]

const isVeniceEffort = effort => effort === 'none' || effort === 'max'

export const API_KEY_PROVIDERS = {
  openrouter: { name: 'OpenRouter', key: 'OPENROUTER_API_KEY', service: 'Chat' },
  venice: { name: 'Venice', key: 'VENICE_API_KEY', service: 'Venice' },
  hexapi: { name: 'HEX', key: 'HEX_API_KEY', service: 'HEX' },
  relayllm: { name: 'RelayLLM', key: 'RELAYLLM_API_KEY', service: 'RelayLLM' },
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
    return { reasoningEfforts: [], effortAvailable: !isVeniceEffort(effort) }
  }
  const choices = provider === 'venice' ? REASONING_EFFORTS : standardEfforts
  let reasoningEfforts
  if (provider === 'claude' && model?.supports_reasoning_effort === false) {
    reasoningEfforts = standardEfforts.map(item => ({ ...item, name: `${item.name} (not used by this model)` }))
  } else if (Array.isArray(model?.reasoning_efforts)) {
    reasoningEfforts = choices.filter(item => model.reasoning_efforts.includes(item.id))
  } else {
    reasoningEfforts = standardEfforts.filter(item => provider === 'openai' || item.id !== 'xhigh')
  }
  return { reasoningEfforts, effortAvailable: reasoningEfforts.some(item => item.id === effort) }
}

export const effortForModelChange = (models, modelId, effort, inheritedEffort) => {
  const model = models.find(item => item.id === modelId)
  const venice = modelProvider(modelId, model) === 'venice'
  if (!model && venice) return effort
  if (!venice && !isVeniceEffort(effort || inheritedEffort)) return effort
  const { reasoningEfforts, effortAvailable } = getReasoningSelection(model, modelId, effort || inheritedEffort)
  if (effortAvailable) return effort
  const fallback = venice ? 'high' : 'medium'
  return reasoningEfforts.find(item => item.id === fallback)?.id || reasoningEfforts[0]?.id || fallback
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
