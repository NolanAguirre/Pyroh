import { useEffect, useState } from 'react'
import { FormToggle } from 'component-library'
import createChatApi from '../common/chatApi.js'

const api = createChatApi()

const AudioAutoSend = () => {
  const [enabled, setEnabled] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    api.getUiSettings({ signal: controller.signal })
      .then(settings => {
        if (!controller.signal.aborted) setEnabled(settings.chatgptAudioAutoSubmit === true)
      })
      .catch(failure => {
        if (!controller.signal.aborted) setError(failure.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [])

  const change = async value => {
    if (loading || saving) return
    setSaving(true)
    setError('')
    try {
      const settings = await api.saveChatgptAudioAutoSubmit(value)
      setEnabled(settings.chatgptAudioAutoSubmit === true)
    } catch (failure) {
      setError(failure.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="chatgpt-settings__field column">
      <label className="chatgpt-settings__field column">
        <span>Auto-send audio</span>
        <FormToggle
          aria-label="Auto-send audio"
          disabled={loading || saving}
          field={{ value: enabled, onChange: event => change(event.target.checked) }}
        />
      </label>
      <p className="chatgpt-settings__hint">Send the message, including existing text, after dictation finishes transcribing. Saves automatically.</p>
      {error && <p className="chatgpt-settings__error" role="alert">{error}</p>}
    </div>
  )
}

export default AudioAutoSend
