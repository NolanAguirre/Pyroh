export const REASONING_EFFORTS = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'XHigh' },
]

export const settingsPath = (accountId, workspaceId) => {
  const query = new URLSearchParams({ account_id: accountId, workspace_id: workspaceId || '' })
  return `/settings?${query}`
}
