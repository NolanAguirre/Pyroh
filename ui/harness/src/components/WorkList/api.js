import { createVoiceClient } from 'component-library'

const createWorkListApi = () => {
  const request = async (path, { body, signal } = {}) => {
    const response = await fetch(`/harness/api${path}`, {
      credentials: 'same-origin', cache: 'no-store', signal,
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw Object.assign(new Error(result.error || 'Could not reach the work list'), { status: response.status })
    return result
  }
  return {
    ...createVoiceClient({ voiceBaseUrl: '/harness/api/voice', uiSettingsUrl: '/harness/api/ui' }),
    list: options => request('/work-list', options),
    submit: body => request('/work-list/requests', { body }),
    getRequest: (id, options) => request(`/kanban/requests/${encodeURIComponent(id)}`, options),
  }
}

export default createWorkListApi()
