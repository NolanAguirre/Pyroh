import { useState } from 'react'
import { Button, Card, CardHeader, CardSection, CheckboxDisplay, FormInput, FormTextarea } from 'component-library'

const LISTS = [
  { key: 'aliases', label: 'Aliases' },
  { key: 'keywords', label: 'Keywords' },
  { key: 'promptTriggers', label: 'Prompt trigger IDs' },
]

const TextField = ({ label, value, onChange, multiline = false, ...props }) => {
  const Input = multiline ? FormTextarea : FormInput
  return <label className="registry-mcp__field column">{label}<Input {...props} field={{ value, onChange: event => onChange(event.target.value) }} /></label>
}

const parseList = (value, key) => {
  const items = [...new Set(value.split('\n').map(item => item.trim()).filter(Boolean))]
  if (items.length > 100 || items.some(item => item.length > 200)) throw new Error(`${key}: use at most 100 entries, each at most 200 characters.`)
  if (key === 'aliases' && items.some(item => !/^[a-z0-9][a-z0-9_-]*$/.test(item))) throw new Error('Aliases must start with a lowercase letter or digit and use only lowercase letters, digits, underscores or hyphens.')
  if (key === 'promptTriggers' && items.some(item => !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(item))) throw new Error('Prompt trigger IDs must start with a letter and use only letters, digits, underscores or hyphens.')
  return items
}

const McpEditor = ({ editor, scope, busy, disabled, onSave, onCancel }) => {
  const { initial, kind, existing } = editor
  const registration = kind === 'service'
  const [draft, setDraft] = useState(() => ({
    id: initial.id || '',
    url: initial.url || '',
    label: initial.label || '',
    description: initial.description || '',
    enabled: initial.enabled ?? true,
    alwaysInclude: initial.alwaysInclude ?? false,
    ...Object.fromEntries(LISTS.map(({ key }) => [key, (initial[key] || []).join('\n')])),
  }))
  const [error, setError] = useState(null)
  const change = (key, value) => setDraft(current => ({ ...current, [key]: value }))
  const save = async event => {
    event.preventDefault()
    if (disabled) return
    setError(null)
    try {
      const settings = {
        enabled: draft.enabled,
        alwaysInclude: draft.alwaysInclude,
        ...Object.fromEntries(LISTS.map(({ key }) => [key, parseList(draft[key], key)])),
      }
      if (!registration) {
        const patch = Object.fromEntries(Object.entries(settings).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(initial[key])))
        if (!Object.keys(patch).length) throw new Error('Change a setting before saving.')
        await onSave({ settings: patch })
        return
      }
      const id = draft.id.trim()
      if (id.length > 80 || !/^[a-z0-9][a-z0-9-]*$/.test(id) || ['constructor', 'prototype'].includes(id)) throw new Error('Use an ID of up to 80 lowercase letters, digits or hyphens, starting with a letter or digit.')
      if (!existing && editor.ids.includes(`user:${id}`)) throw new Error('That user service already exists. Edit its registration instead.')
      const url = draft.url.trim()
      let parsed
      try { parsed = new URL(url) } catch { throw new Error('Enter an absolute HTTP or HTTPS URL.') }
      if (url.length > 4096 || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.hash) throw new Error('Use an HTTP or HTTPS URL without credentials or a fragment, up to 4096 characters.')
      const label = draft.label.trim()
      const description = draft.description.trim()
      if (label.length > 200 || description.length > 2000) throw new Error('Labels allow up to 200 characters and descriptions up to 2000.')
      await onSave({ id, service: { url, ...settings, ...(label ? { label } : {}), ...(description ? { description } : {}) } })
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <Card>
      <CardHeader><strong>{registration ? `${existing ? 'Edit' : 'Add'} HTTP service` : `Settings for ${editor.id}`}</strong></CardHeader>
      <CardSection>
        <form className="registry-mcp__editor column" onSubmit={save}>
          <p className="hint">Saving to {scope}. {registration ? 'Registration values are defaults. Scoped settings can override them.' : 'Only changed fields are saved. Lists replace inherited lists, and a blank list clears the effective list. Reset scoped settings to inherit again.'}</p>
          {registration && <>
            <div className="registry-mcp__fields row">
              <TextField label="Local ID" value={draft.id} onChange={value => change('id', value)} disabled={disabled || existing} placeholder="docs" />
              <TextField label="Label (optional)" value={draft.label} onChange={value => change('label', value)} disabled={disabled} maxLength={200} />
            </div>
            <TextField label="HTTP service URL" value={draft.url} onChange={value => change('url', value)} disabled={disabled} placeholder="https://example.com/mcp" />
            <TextField label="Description (optional)" value={draft.description} onChange={value => change('description', value)} disabled={disabled} multiline rows={2} maxLength={2000} />
          </>}
          <div className="registry-mcp__actions row">
            <CheckboxDisplay label="Enabled" checked={draft.enabled} toggle={() => change('enabled', !draft.enabled)} disabled={disabled} />
            <CheckboxDisplay label="Always include" checked={draft.alwaysInclude} toggle={() => change('alwaysInclude', !draft.alwaysInclude)} disabled={disabled} />
          </div>
          <div className="registry-mcp__fields row">
            {LISTS.map(({ key, label }) => <TextField key={key} label={`${label} (one per line)`} value={draft[key]} onChange={value => change(key, value)} disabled={disabled} multiline rows={3} />)}
          </div>
          {error && <p className="registry-mcp__error" role="alert">{error}</p>}
          <div className="registry-mcp__actions row">
            <Button type="submit" size="sm" disabled={disabled}>{busy ? 'Saving…' : 'Save'}</Button>
            <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={busy}>Cancel</Button>
          </div>
        </form>
      </CardSection>
    </Card>
  )
}

export default McpEditor
