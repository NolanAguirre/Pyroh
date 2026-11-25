import existingApi from '../api.js'

const BASE_URL = import.meta.env.BASE_URL.replace(/\/$/, '')

const modelSettingsUrl = workspaceId => {
  const machine = existingApi.machineOf(workspaceId)
  const id = machine ? workspaceId.slice(0, workspaceId.lastIndexOf('@')) : workspaceId
  const query = new URLSearchParams(id ? { workspaceId: id } : {})
  return `${BASE_URL}${machine ? `/m/${encodeURIComponent(machine)}` : ''}/api/model-settings${query.size ? `?${query}` : ''}`
}

const readResponse = async response => {
  const body = await response.json().catch(() => null)
  if (!response.ok) {
    const error = new Error(body?.error || response.statusText || `HTTP ${response.status}`)
    error.status = response.status
    error.body = body
    throw error
  }
  return body
}

export const getModelSettings = (workspaceId, { signal } = {}) => {
  return fetch(modelSettingsUrl(workspaceId), { signal, cache: 'no-store' }).then(readResponse)
}

export const patchModelSettings = (workspaceId, values, { signal } = {}) => {
  return fetch(modelSettingsUrl(workspaceId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values }),
    signal,
  }).then(readResponse).then(result => {
    window.dispatchEvent(new CustomEvent('harness:model-settings-changed', { detail: { workspaceId } }))
    return result
  })
}

const api = { ...existingApi, getModelSettings, patchModelSettings }

export default api
