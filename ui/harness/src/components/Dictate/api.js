import { createVoiceClient } from 'component-library'

const createDictateApi = () => {
  const request = async (path, { method = 'GET', body } = {}) => {
    let response
    try {
      response = await fetch(`/harness/api/dictation${path}`, {
        method, credentials: 'same-origin', cache: 'no-store',
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      })
    } catch {
      throw new Error('Could not reach the server. Check your connection and try again.')
    }
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw Object.assign(new Error(result.error || 'Could not reach your notes'), { status: response.status })
    return result
  }

  return {
    ...createVoiceClient({ voiceBaseUrl: '/harness/api/voice', uiSettingsUrl: '/harness/api/ui' }),
    load: () => request(''),
    addNote: note => request('/notes', { method: 'POST', body: note }),
    removeNote: id => request(`/notes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    clearNotes: () => request('/notes', { method: 'DELETE' }),
    summarize: () => request('/summary', { method: 'POST' }),
  }
}

export default createDictateApi()
