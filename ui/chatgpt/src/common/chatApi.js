import { getTtsMode, getTtsPath, getTtsSelection, getWavenetOptions } from '../../../harness/src/common/ttsMode'
import { decodeSpeech } from 'component-library'

const CHATGPT_FONT_SIZE_EVENT = 'chatgpt-transcript-font-size'
const CHATGPT_AUDIO_AUTO_SUBMIT_EVENT = 'chatgpt-audio-auto-submit'

let uiSettingsSave = Promise.resolve()

export { CHATGPT_FONT_SIZE_EVENT, CHATGPT_AUDIO_AUTO_SUBMIT_EVENT }

const createChatApi = () => {
  const base = '/chatgpt/api'

  const request = async (path, options = {}) => {
    const response = await fetch(`${base}${path}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: { 'Content-Type': 'application/json', ...options.headers },
    })
    if (!response.ok) {
      const result = await response.json().catch(() => ({}))
      throw new Error(typeof result.error === 'string' ? result.error : 'The request could not be completed.')
    }
    return response
  }

  const get = async (path, options = {}) => {
    return (await request(path, options)).json()
  }

  const post = async (path, body = {}, options = {}) => {
    return (await request(path, { ...options, method: 'POST', body: JSON.stringify(body) })).json()
  }

  const sendMessage = async (id, content, onEvent, filesEnabled = true, options = {}) => {
    const response = await request(`/conversations/${encodeURIComponent(id)}/messages`, {
      ...options,
      method: 'POST',
      body: JSON.stringify({ content, files_enabled: filesEnabled }),
    })
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
      throw new Error('The reply stream is unavailable. Reload the saved chat.')
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let complete = false
    const dispatch = block => {
      const lines = block.split(/\r?\n/)
      const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim() || 'message'
      const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
      if (!data) return
      const value = JSON.parse(data)
      onEvent(event, value)
      if (event === 'done') complete = true
      if (event === 'error') throw new Error(value.message || 'The reply could not finish.')
    }
    try {
      while (true) {
        const { value, done } = await reader.read()
        buffer += decoder.decode(value, { stream: !done })
        let boundary = buffer.match(/\r?\n\r?\n/)
        while (boundary) {
          dispatch(buffer.slice(0, boundary.index))
          buffer = buffer.slice(boundary.index + boundary[0].length)
          boundary = buffer.match(/\r?\n\r?\n/)
        }
        if (done) break
      }
      if (buffer.trim()) dispatch(buffer)
      if (!complete) throw new Error('The connection ended before the reply finished. Reload the saved chat.')
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }

  const exportUrl = id => `${base}/conversations/${encodeURIComponent(id)}/export`

  const transcribeAudio = async (audio, { signal } = {}) => {
    const response = await fetch('/api/voice/transcriptions', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': audio.type },
      body: audio,
      signal,
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) {
      const error = new Error(typeof result.error === 'string' ? result.error : 'Audio transcription failed.')
      error.status = response.status
      error.body = result
      throw error
    }
    return result
  }

  const requestUiSettings = async (options = {}) => {
    const response = await fetch('/harness/api/ui', {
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

  const getVoiceResource = async (path, { signal } = {}) => {
    const response = await fetch(path, { signal, cache: 'no-store', credentials: 'same-origin' })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'Could not load speech configuration.')
    return result
  }

  const getVoiceConfig = options => getVoiceResource('/api/voice/config', options)

  const getTtsVoices = async (options = {}) => {
    const [settings, config] = await Promise.all([getUiSettings(options), getVoiceConfig(options)])
    return getVoiceResource(getTtsPath(getTtsMode(settings, config), 'voices'), options)
  }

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

  const synthesizeSpeech = async (text, { signal, cursor } = {}) => {
    const [settings, config] = await Promise.all([
      getUiSettings({ signal }),
      fetch('/api/voice/config', { signal, cache: 'no-store', credentials: 'same-origin' }).then(async response => {
        const result = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'Could not load speech configuration.')
        return result
      }),
    ])
    const mode = getTtsMode(settings, config)
    const savedSpeed = settings?.chatgptTtsSpeed
    const speed = Number.isFinite(savedSpeed) && savedSpeed >= 0.5 && savedSpeed <= 2 ? savedSpeed : 1
    const response = await fetch(getTtsPath(mode, 'speech/aligned'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, cursor, speed, ...getTtsSelection(settings, mode), ...getWavenetOptions(settings, mode) }),
      signal,
    })
    if (!response.ok) {
      const result = await response.json().catch(() => ({}))
      throw new Error(typeof result.error === 'string' ? result.error : 'Could not prepare speech.')
    }
    return decodeSpeech(await response.json(), text)
  }

  return { get, post, sendMessage, exportUrl, transcribeAudio, synthesizeSpeech, getUiSettings, setUiSettings, getVoiceConfig, getTtsVoices, saveChatgptTtsSpeed, saveChatgptTranscriptFontSize, saveChatgptAudioAutoSubmit }
}

export default createChatApi
