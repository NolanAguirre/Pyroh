import { useEffect, useRef, useState } from 'react'
import { Button, FormToggle } from 'component-library'
import TtsVoiceSettings from '../../../harness/src/common/TtsVoiceSettings'
import WavenetSettings from '../../../harness/src/components/WavenetSettings'
import { getTtsMode, getTtsSelection } from '../../../harness/src/common/ttsMode'
import createChatApi from '../common/chatApi'

const api = createChatApi()

const SpeechVoiceSettings = () => {
  const busy = useRef(false)
  const [settings, setSettings] = useState(null)
  const [config, setConfig] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setError('')
    Promise.all([api.getUiSettings(), api.getVoiceConfig()]).then(([saved, voiceConfig]) => {
      if (!active) return
      setSettings(saved)
      setConfig(voiceConfig)
    }).catch(failure => {
      if (active) setError(failure.message)
    })
    return () => { active = false }
  }, [attempt])

  const save = async patch => {
    if (busy.current) return
    busy.current = true
    setSaving(true)
    setError('')
    try {
      setSettings(await api.setUiSettings(patch))
    } catch (failure) {
      setError(failure.message)
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  const loaded = settings && config
  const mode = getTtsMode(settings, config)
  const selection = getTtsSelection(settings, mode)

  return (
    <div className="speech-voice-settings column" aria-busy={saving}>
      {loaded && <>
        {config.wavenetAvailable === true && <label className="column">
          <span>Text-to-speech: {mode === 'cloud' ? 'WaveNet' : 'Local'}</span>
          <FormToggle aria-label="Cloud text-to-speech" disabled={saving}
            field={{ value: mode === 'cloud', onChange: event => save({ ttsMode: event.target.checked ? 'cloud' : 'local', ttsVoice: '', ttsSpeakerId: '' }) }} />
        </label>}
        <TtsVoiceSettings key={`${settings.ttsMode}:${mode}`} client={api} voice={selection.voice}
          speakerId={selection.speakerId} timeoutMs={mode === 'cloud' ? null : 5000} disabled={saving}
          onChange={patch => save({ ...patch, ttsMode: mode })} />
        {mode === 'cloud' && <WavenetSettings client={api} disabled={saving} />}
      </>}
      {!loaded && !error && <p role="status">Loading voice settings…</p>}
      {error && <p role="alert">{error}</p>}
      {error && !loaded && <Button type="button" size="sm" variant="secondary" onClick={() => setAttempt(value => value + 1)}>Retry voice settings</Button>}
    </div>
  )
}

export default SpeechVoiceSettings
