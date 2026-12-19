import { useEffect, useState } from 'react'
import { Button, DevScope, FormInput } from 'component-library'
import { useWorkspaceApi } from '../common/workspaceApi'

const MAX_LENGTH = 120
const normalize = value => value.trim().replace(/\s+/g, ' ')
const comparisonKey = value => normalize(value).replace(/[‘’]/g, "'").toLowerCase()

const SpellcheckDictionary = ({ devId, autoFocus }) => {
  const api = useWorkspaceApi()
  const [entries, setEntries] = useState(null)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      setError('')
      setEntries(null)
      try {
        const { settings } = await api.getUiSettings()
        if (!cancelled) setEntries(settings.spellcheckDictionary)
      } catch (err) {
        if (!cancelled) setError(err.message || 'Could not load the dictionary.')
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [api, attempt])

  if (!entries) {
    if (!error) {
      return (
        <DevScope id={devId} state={{ loading: true }}>
          <DevScope id="q7jsp8t">
            <p className="hint" role="status">Loading dictionary…</p>
          </DevScope>
        </DevScope>
      )
    }
    return (
      <DevScope id={devId} state={{ loading: true, error: true }}>
        <div className="spellcheck-dictionary__row">
          <DevScope id="9e1oa7j">
            <p className="hint hint--error" role="alert">{error}</p>
          </DevScope>
          <Button type="button" size="sm" devId="nzzy11n" onClick={() => setAttempt(value => value + 1)}>Retry</Button>
        </div>
      </DevScope>
    )
  }

  const entry = normalize(draft)
  const key = comparisonKey(entry)
  const duplicate = entries.some(value => comparisonKey(value) === key)
  const canAdd = entry.length > 0 && entry.length <= MAX_LENGTH && !duplicate && !saving

  const save = async (next, clearDraft = false) => {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const { settings } = await api.setUiSettings({ spellcheckDictionary: next })
      setEntries(settings.spellcheckDictionary)
      if (clearDraft) setDraft('')
    } catch (err) {
      setError(err.message || 'Could not save the dictionary.')
    } finally {
      setSaving(false)
    }
  }

  const add = event => {
    event.preventDefault()
    if (canAdd) save([...entries, entry], true)
  }

  return (
    <DevScope id={devId} state={{ error: Boolean(error) }}>
      <div className="spellcheck-dictionary">
        <form className="spellcheck-dictionary__row" onSubmit={add}>
          <DevScope id="10f1214" state={{ empty: entry.length === 0, duplicate }}>
            <FormInput
              autoFocus={autoFocus}
              aria-label="Custom word or phrase"
              placeholder="Word or phrase"
              spellCheck={false}
              maxLength={MAX_LENGTH}
              readOnly={saving}
              field={{ value: draft, onChange: event => setDraft(event.target.value) }}
            />
          </DevScope>
          <Button type="submit" size="sm" devId="7gk8lvk" disabled={!canAdd}>Add</Button>
        </form>
        <DevScope id="7nxx0rl" state={{ saving, duplicate }}>
          <p className="hint" role="status">
            {saving ? 'Saving…' : duplicate ? 'Already in the dictionary.' : 'Press Enter to add a word or phrase for spellcheck. Up to 120 characters.'}
          </p>
        </DevScope>
        {error ? <DevScope id="9e1oa7j"><p className="hint hint--error" role="alert">{error}</p></DevScope> : null}
        {entries.length ? (
          <ul className="spellcheck-dictionary__list" aria-label="Custom words and phrases">
            {entries.map((value, index) => (
              <DevScope id="2vxxsu2" key={value} state={{ entry: value }}>
                <li className="spellcheck-dictionary__row">
                  <span>{value}</span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    devId="ri8xcyc"
                    aria-label={`Remove ${value}`}
                    disabled={saving}
                    onClick={() => save(entries.filter((_, i) => i !== index))}
                  >
                    Remove
                  </Button>
                </li>
              </DevScope>
            ))}
          </ul>
        ) : <DevScope id="pp0sxwg"><p className="hint">No custom words or phrases yet.</p></DevScope>}
      </div>
    </DevScope>
  )
}

export default SpellcheckDictionary
