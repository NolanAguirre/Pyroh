import { useEffect, useId, useRef, useState } from 'react'
import { Button, DevScope, FormRange } from 'component-library'
import { uiSettingsLabels } from '../common/uiSettingsLabels'
import './WavenetSettings.css'

const WavenetSettings = ({ devId, client, disabled = false }) => {
  const id = useId()
  const busy = useRef(false)
  const nextRow = useRef(0)
  const [pitch, setPitch] = useState(0)
  const [rows, setRows] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setError('')
    client.getUiSettings().then(result => {
      if (!active) return
      const settings = result.settings || result
      setPitch(settings.ttsPitch ?? 0)
      setRows((settings.ttsPronunciationDictionary || []).map(entry => ({ ...entry, id: nextRow.current++ })))
      setLoaded(true)
    }).catch(failure => {
      if (active) setError(failure.message || 'Could not load WaveNet settings.')
    })
    return () => { active = false }
  }, [client, attempt])

  const editRow = (id, field, value) => {
    setRows(current => current.map(row => row.id === id ? { ...row, [field]: value } : row))
    setStatus('')
  }

  const save = async () => {
    if (busy.current) return
    const dictionary = rows.map(({ phrase, sayAs }) => ({ phrase: phrase.trim(), sayAs: sayAs.trim() }))
    if (dictionary.some(row => !row.phrase || !row.sayAs)) {
      setError('Fill in both fields for each row, or remove the empty row.')
      return
    }
    busy.current = true
    setSaving(true)
    setError('')
    setStatus('')
    try {
      const result = await client.setUiSettings({ ttsPitch: pitch, ttsPronunciationDictionary: dictionary })
      const settings = result.settings || result
      setPitch(settings.ttsPitch)
      setRows(settings.ttsPronunciationDictionary.map(entry => ({ ...entry, id: nextRow.current++ })))
      setStatus('WaveNet settings saved. Applies to new speech requests in Harness and GPT.')
    } catch (failure) {
      setError(failure.message || 'Could not save WaveNet settings.')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  const locked = disabled || !loaded || saving

  return (
    <DevScope id={devId} state={{ loaded, saving, error: Boolean(error) }}>
      <div className="wavenet-settings column" aria-busy={saving}>
        <h3 className="wavenet-settings__title">{uiSettingsLabels.wavenet}</h3>
        <DevScope id="idakfkb" state={{ pitch, locked }}>
          <label className="wavenet-settings__field column">
            <span>Pitch: {pitch > 0 ? '+' : ''}{pitch} semitones</span>
            <FormRange min={-20} max={20} step={0.5} showValue={false} disabled={locked}
              aria-label={uiSettingsLabels.pitch} aria-valuetext={`${pitch} semitones`}
              field={{ name: `${id}-pitch`, value: pitch, onChange: event => {
                setPitch(Number(event.target.value))
                setStatus('')
              } }} />
            <span className="wavenet-settings__hint">0 is the normal pitch. Negative values lower the voice; positive values raise it.</span>
          </label>
        </DevScope>
        <DevScope id="smrcjkw" state={{ locked, count: rows.length }}>
          <div className="wavenet-settings__field column">
            <h4 className="wavenet-settings__title">{uiSettingsLabels.pronunciation}</h4>
            <p className="wavenet-settings__hint" id={`${id}-dictionary-help`}>Use ordinary spoken words. For example, word or phrase “SQL” and say as “sequel”. Only WaveNet uses these replacements. Voice, pitch, and dictionary are shared by Harness and GPT; each keeps its own speed.</p>
            <p className="wavenet-settings__hint">Matches are case-sensitive whole phrases. Longer phrases win; replacements are read once. Up to 50 rows, 120 characters per field, and 4096 characters total.</p>
            {rows.map((row, index) => (
              <DevScope id="ou36k0y" key={row.id} state={{ id: row.id }}>
                <div className="wavenet-settings__row row">
                  <DevScope id="apoobt0" state={{ id: row.id, locked }}>
                    <label className="wavenet-settings__field column">
                      <span>Word or phrase</span>
                      <input type="text" value={row.phrase} maxLength={120} disabled={locked}
                        aria-label={`Word or phrase ${index + 1}`} aria-describedby={`${id}-dictionary-help`}
                        onChange={event => editRow(row.id, 'phrase', event.target.value)} />
                    </label>
                  </DevScope>
                  <DevScope id="sv6zn9x" state={{ id: row.id, locked }}>
                    <label className="wavenet-settings__field column">
                      <span>Say as</span>
                      <input type="text" value={row.sayAs} maxLength={120} disabled={locked}
                        aria-label={`Say as ${index + 1}`} onChange={event => editRow(row.id, 'sayAs', event.target.value)} />
                    </label>
                  </DevScope>
                  <Button devId="l28r1xo" type="button" size="sm" variant="secondary" disabled={locked}
                    aria-label={`Remove pronunciation ${index + 1}`} onClick={() => {
                      setRows(current => current.filter(entry => entry.id !== row.id))
                      setStatus('')
                    }}>Remove</Button>
                </div>
              </DevScope>
            ))}
            <Button devId="sxmnb3s" type="button" size="sm" variant="secondary" disabled={locked || rows.length >= 50}
              onClick={() => {
                const row = { id: nextRow.current++, phrase: '', sayAs: '' }
                setRows(current => [...current, row])
                setStatus('')
              }}>Add pronunciation</Button>
          </div>
        </DevScope>
        <Button devId="zajuup1" type="button" size="sm" disabled={locked} onClick={save}>{saving ? 'Saving…' : 'Save WaveNet settings'}</Button>
        {!loaded && !error && <p className="wavenet-settings__hint" role="status">Loading WaveNet settings…</p>}
        {status && <p className="wavenet-settings__hint" role="status">{status}</p>}
        {error && <p className="wavenet-settings__error" role="alert">{error}</p>}
        {error && !loaded && <Button devId="mx0h3gh" type="button" size="sm" variant="secondary" onClick={() => setAttempt(value => value + 1)}>Retry settings</Button>}
      </div>
    </DevScope>
  )
}

export default WavenetSettings
