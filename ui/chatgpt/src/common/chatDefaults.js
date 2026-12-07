export const REASONING_EFFORTS = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'XHigh' },
]

export const isClaudeModel = modelId => Boolean(modelId?.startsWith('claude:'))

export const getReasoningEfforts = (models, modelId) => {
  const model = models.find(item => item.id === modelId)
  if (model?.provider === 'claude' && model.supports_reasoning_effort === false) {
    return REASONING_EFFORTS.map(item => ({ ...item, name: `${item.name} (not used by this model)` }))
  }
  const claude = isClaudeModel(modelId) || model?.provider === 'claude'
  return REASONING_EFFORTS.filter(item => (!claude || item.id !== 'xhigh' || model?.reasoning_efforts?.includes('xhigh'))
    && (!Array.isArray(model?.reasoning_efforts) || model.reasoning_efforts.includes(item.id)))
}

export const modelOptions = (models, selectedId) => {
  return [
    ...(selectedId && !models.some(item => item.id === selectedId) ? [{ value: selectedId, displayValue: `${selectedId} (unavailable)` }] : []),
    ...models.map(item => ({ value: item.id, displayValue: item.name })),
  ]
}

export const settingsPath = (accountId, workspaceId) => {
  const query = new URLSearchParams({ account_id: accountId, workspace_id: workspaceId || '' })
  return `/settings?${query}`
}
