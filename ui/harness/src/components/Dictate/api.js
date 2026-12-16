import { createVoiceClient } from 'component-library'
import { at } from '../../common/serviceRoutes'

const createDictateApi = machine => {
  const base = at(machine, '/api')
  const request = async (path, { method = 'GET', body } = {}) => {
    let response
    try {
      response = await fetch(`${base}/dictation${path}`, {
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
    ...createVoiceClient({ voiceBaseUrl: `${base}/voice`, uiSettingsUrl: `${base}/ui` }),
    load: () => request(''),
    addNote: note => request('/notes', { method: 'POST', body: note }),
    removeNote: id => request(`/notes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    clearNotes: () => request('/notes', { method: 'DELETE' }),
    summarize: () => request('/summary', { method: 'POST' }),
  }
}

export default createDictateApi
