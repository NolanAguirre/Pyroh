import { createVoiceClient } from 'component-library'
import { at } from '../../../harness/src/common/serviceRoutes'
import { chatBase, chatMachine, voiceBase } from './chatRoutes'
import { embedded, pins, requireScope, scopedPath, checkChatResult, checkScopeError, blockScope } from './embeddedChat.js'

const CHATGPT_FONT_SIZE_EVENT = 'chatgpt-transcript-font-size'
const CHATGPT_AUDIO_AUTO_SUBMIT_EVENT = 'chatgpt-audio-auto-submit'

let uiSettingsSave = Promise.resolve()

export { CHATGPT_FONT_SIZE_EVENT, CHATGPT_AUDIO_AUTO_SUBMIT_EVENT }

const createChatApi = (machine = chatMachine) => {
  const base = chatBase(machine)

  const request = async (path, options = {}) => {
    const response = await fetch(`${base}${scopedPath(path)}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: { 'Content-Type': 'application/json', ...options.headers },
    })
    if (!response.ok) {
      const result = await response.json().catch(() => ({}))
      checkScopeError(response.status, result)
      throw Object.assign(new Error(typeof result.error === 'string' ? result.error : 'The request could not be completed.'), { status: response.status })
    }
    return response
  }

  const get = async (path, options = {}) => {
    return checkChatResult(path, await (await request(path, options)).json())
  }

  const post = async (path, body = {}, options = {}) => {
    if (embedded && (path.startsWith('/auth/') || path === '/workspaces' || path === '/settings')) throw blockScope()
    requireScope(body)
    const payload = embedded ? { ...body, ...pins } : body
    const response = await request(path, { ...options, method: 'POST', body: JSON.stringify(payload) })
    return checkChatResult(path, await response.json(), 'POST')
  }

  const sendMessage = async (id, content, filesEnabled = true, model, reasoningEffort, options = {}, attachmentIds = [], accountId) => {
    return post(`/conversations/${encodeURIComponent(id)}/messages`, { content, files_enabled: filesEnabled, model, reasoning_effort: reasoningEffort, attachment_ids: attachmentIds, account_id: accountId }, options)
  }

  const uploadAttachment = async (id, accountId, file, { signal } = {}) => {
    const ticket = await post(`/conversations/${encodeURIComponent(id)}/attachments`, { account_id: accountId, filename: file.name, size: file.size }, { signal })
    if (embedded && ticket.url !== `/attachments/${ticket.id}`) throw blockScope()
    const result = await (await request(ticket.url, { method: 'PUT', body: file, signal, headers: { 'Content-Type': 'application/octet-stream', 'X-ChatGPT-Account': accountId } })).json()
    requireScope(result)
    if (embedded && result.attachment?.id !== ticket.id) throw blockScope()
    return result.attachment
  }

  const downloadAttachment = async (id, attachmentId, accountId, { signal } = {}) => {
    requireScope({ account_id: accountId })
    const response = await request(`/conversations/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`, {
      signal,
      headers: { 'X-ChatGPT-Account': accountId },
    })
    return response.blob()
  }

  const exportUrl = id => `${base}/conversations/${encodeURIComponent(id)}/export`

  const requestUiSettings = async (options = {}) => {
    const response = await fetch(at(machine, '/api/ui'), {
      cache: 'no-store',
      credentials: 'same-origin',
      ...options,
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'Could not load or save speech settings.')
    if (!result.settings) throw new Error('Speech settings are unavailable.')
    return result.settings
  }

  const getUiSettings = async (options = {}) => {
    await uiSettingsSave.catch(() => {})
    return requestUiSettings(options)
  }

  const setUiSettings = (patch, options = {}) => {
    uiSettingsSave = uiSettingsSave.catch(() => {}).then(() => requestUiSettings({
      ...options,
      signal: undefined,
      keepalive: true,
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }))
    return uiSettingsSave
  }

  const saveChatgptTtsSpeed = (speed, options = {}) => setUiSettings({ chatgptTtsSpeed: speed }, options)

  const saveChatgptAudioAutoSubmit = async (enabled, options = {}) => {
    const settings = await setUiSettings({ chatgptAudioAutoSubmit: enabled }, options)
    window.dispatchEvent(new CustomEvent(CHATGPT_AUDIO_AUTO_SUBMIT_EVENT, { detail: settings.chatgptAudioAutoSubmit === true }))
    return settings
  }

  const voice = createVoiceClient({ voiceBaseUrl: voiceBase(machine), getUiSettings, speedSetting: 'chatgptTtsSpeed', playbackSpeed: true })

  const saveChatgptTranscriptFontSize = (size, options = {}) => {
    uiSettingsSave = uiSettingsSave.catch(() => {}).then(() => requestUiSettings({
      ...options,
      signal: undefined,
      keepalive: true,
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatgptTranscriptFontSize: size }),
    }))
    window.dispatchEvent(new CustomEvent(CHATGPT_FONT_SIZE_EVENT, { detail: size }))
    return uiSettingsSave
  }

  return { ...voice, get, post, sendMessage, uploadAttachment, downloadAttachment, exportUrl, getUiSettings, setUiSettings, saveChatgptTtsSpeed, saveChatgptTranscriptFontSize, saveChatgptAudioAutoSubmit }
}

export default createChatApi
