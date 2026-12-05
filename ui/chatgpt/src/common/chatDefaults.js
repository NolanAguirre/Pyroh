export const REASONING_EFFORTS = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'XHigh' },
]

export const isClaudeModel = modelId => Boolean(modelId?.startsWith('claude:'))

export const getReasoningEfforts = (models, modelId) => {
  const model = models.find(item => item.id === modelId)
  const claude = isClaudeModel(modelId) || model?.provider === 'claude'
  return REASONING_EFFORTS.filter(item => (!claude || item.id !== 'xhigh')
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
