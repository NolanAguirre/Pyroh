import { at, splitId } from '../../common/serviceRoutes'

const target = workspaceId => {
  const { id, machine } = splitId(workspaceId)
  return { workspaceId: id, url: at(machine, '/api/epic-executions') }
}

const readResponse = async response => {
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(body?.error || response.statusText || `HTTP ${response.status}`)
  if (!body) throw new Error('The execution API returned no data.')
  return body
}

export const listEpicExecutions = (workspaceId, signal) => {
  const location = target(workspaceId)
  return fetch(`${location.url}?${new URLSearchParams({ workspaceId: location.workspaceId })}`, {
    signal, cache: 'no-store',
  }).then(readResponse)
}

export const getEpicExecution = (workspaceId, executionId, signal) => {
  return fetch(`${target(workspaceId).url}/${encodeURIComponent(executionId)}`, {
    signal, cache: 'no-store',
  }).then(readResponse)
}

export const controlEpicExecution = (workspaceId, executionId, action, signal) => {
  return fetch(`${target(workspaceId).url}/${encodeURIComponent(executionId)}/control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action }),
    signal,
  }).then(readResponse)
}
