import { useEffect, useId, useState } from 'react'
import { Button, DevScope, FormLabel, FormSelect } from 'component-library'
import { uiSettingsLabels } from './uiSettingsLabels'

const VoiceSelect = ({ devId, label, value, options, onChange, disabled }) => {
  const name = useId()
  return (
    <DevScope id={devId} state={{ disabled }}>
      <div className="field column">
        <FormLabel field={{ name }}>{label}</FormLabel>
        <FormSelect disabled={disabled} field={{
          name,
          value: String(options.findIndex(option => option.id === value)),
          options: options.map((option, index) => ({ value: String(index), displayValue: option.label })),
          onChange: event => onChange(options[Number(event.target.value)].id),
        }} />
      </div>
    </DevScope>
  )
}

const TtsVoiceSettings = ({ devId, client, voice = '', speakerId = '', onChange, disabled = false, timeoutMs = 5000 }) => {
  const [catalog, setCatalog] = useState(null)
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const timer = timeoutMs == null ? null : setTimeout(() => controller.abort(), timeoutMs)
    setLoading(true)
    setCatalog(null)
    Promise.resolve().then(() => client.getTtsVoices({ signal: controller.signal }))
      .then(result => {
        if (active && Array.isArray(result?.voices)) setCatalog(result)
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer)
        if (active) setLoading(false)
      })
    return () => {
      active = false
      clearTimeout(timer)
      controller.abort()
    }
  }, [client, attempt, timeoutMs])

  const voices = catalog?.voices || []
  const defaultVoice = voices.find(item => item.id === catalog?.defaultVoice)
  const selected = voices.find(item => item.id === (voice || catalog?.defaultVoice))
  const options = [{ id: '', label: defaultVoice ? `Default (${defaultVoice.label})` : 'Default voice' }, ...voices]
  if (voice && !voices.some(item => item.id === voice)) {
    options.push({ id: voice, label: `${voice} (saved, unavailable)` })
  }
  const speakers = selected?.speakers || []
  const narratorOptions = [{ id: '', label: 'Voice default' }, ...speakers]
  const narrator = speakers.some(item => item.id === speakerId) ? speakerId : ''
  const unavailable = !loading && !catalog?.available
  const missingVoice = catalog?.available && voice && !selected
  const missingSpeaker = catalog?.available && selected && speakerId !== '' && narrator === ''

  return (
    <DevScope id={devId} state={{ loading, unavailable, disabled }}>
      <div className="column" aria-busy={loading}>
        <VoiceSelect devId="wz9066y" label={uiSettingsLabels.ttsVoice} value={voice} options={options} disabled={disabled || loading}
          onChange={next => onChange({ ttsVoice: next, ttsSpeakerId: '' })} />
        {catalog?.available && speakers.length > 1 && <VoiceSelect devId="ynoo18p" label={uiSettingsLabels.narrator} value={narrator}
          options={narratorOptions} disabled={disabled || loading}
          onChange={next => onChange({ ttsVoice: voice, ttsSpeakerId: next })} />}
        {loading && <p className="hint" role="status">Loading voices…</p>}
        {unavailable && <>
          <p className="hint" role="status">Voice list unavailable. Your saved choice is kept.</p>
          <Button devId="8muvv91" type="button" size="sm" variant="secondary" disabled={disabled} onClick={() => setAttempt(value => value + 1)}>Retry voices</Button>
        </>}
        {missingVoice && <p className="hint">The saved voice is unavailable. Choose a voice or use the default.</p>}
        {missingSpeaker && <p className="hint">The saved narrator is unavailable. Playback uses the voice’s default narrator.</p>}
      </div>
    </DevScope>
  )
}

export default TtsVoiceSettings
