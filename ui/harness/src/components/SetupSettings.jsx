import { useEffect, useId, useState } from 'react'
import { Button, FormToggle } from 'component-library'
import api from '../api'

const savedValue = field => {
  if (field.kind === 'secret' || field.value == null) return ''
  if (field.kind === 'boolean' && field.value !== '') {
    return String(/^(true|1|yes|on)$/i.test(String(field.value)))
  }
  return String(field.value)
}

const conditionLabel = condition => {
  if (typeof condition === 'string') return condition
  if (!condition?.key) return ''
  const key = [condition.component, condition.key].filter(Boolean).join(' / ')
  const value = condition.value ?? condition.equals
  return value == null ? key : `${key} = ${value}`
}

const SetupField = ({ field, value, disabled, onChange }) => {
  const id = useId()
  const props = {
    id,
    className: 'text-input',
    'aria-describedby': `${id}-hint`,
    disabled,
    value,
    onChange: event => onChange(event.target.value),
  }
  const condition = conditionLabel(field.requiredWhen)
  const state = field.missing ? 'Missing' : field.configured ? 'Configured' : 'Unset'
  let control
  if (field.kind === 'system') {
    control = <output id={id}>{value || state}</output>
  } else if (field.kind === 'secret') {
    control = <input {...props} type="password" autoComplete="new-password" spellCheck={false}
      placeholder={field.configured ? 'Enter a replacement' : 'Enter a secret'} />
  } else if (field.kind === 'boolean' && savedValue(field) !== '') {
    control = <FormToggle id={id} aria-describedby={props['aria-describedby']} disabled={disabled}
      field={{ value: value === 'true', onChange: event => onChange(String(event.target.checked)) }} />
  } else if (field.kind === 'boolean') {
    control = <select {...props}>
      <option value="">Choose a value</option>
      <option value="true">On</option>
      <option value="false">Off</option>
    </select>
  } else if (field.options?.length) {
    const options = field.options.map(option => typeof option === 'object' ? option : { value: option, label: option })
    control = <select {...props}>
      <option value="">Choose a value</option>
      {value && !options.some(option => String(option.value) === value) && <option value={value}>{value}</option>}
      {options.filter(option => option.value !== '').map(option =>
        <option key={option.value} value={option.value}>{option.label ?? option.value}</option>)}
    </select>
  } else {
    control = <input {...props} type="text" autoCapitalize="none" spellCheck={false} />
  }

  return <div className="field ui-settings__card">
    <label className="field__label" htmlFor={id}>{field.key}</label>
    <div id={`${id}-hint`} className="hint">
      {field.description && <p>{field.description}</p>}
      {condition && <p>Required when {condition}.</p>}
      <p><span className={field.missing ? 'hint--error' : undefined}>{state}</span> · Source: {field.source}
        {field.kind === 'system' && ' · Read-only system setting'}</p>
    </div>
    {control}
  </div>
}

const errorStatus = err => err.status ? ` (HTTP ${err.status})` : ''

const SetupSettings = () => {
  const [status, setStatus] = useState(null)
  const [view, setView] = useState('features')
  const [query, setQuery] = useState('')
  const [changes, setChanges] = useState([])
  const [attempt, setAttempt] = useState(0)
  const [operation, setOperation] = useState('load')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [initialized, setInitialized] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setOperation('load')
    setError('')
    api.getSetup({ signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      setView(result.components.some(component => component.fields.some(field => field.missing)) ? 'missing' : 'features')
      setStatus(result)
    }).catch(err => {
      if (!controller.signal.aborted) setError(err.body?.error || `Could not load setup${errorStatus(err)}.`)
    }).finally(() => {
      if (!controller.signal.aborted) setOperation('')
    })
    return () => controller.abort()
  }, [attempt])

  const edit = (component, field, value) => {
    setChanges(previous => {
      const others = previous.filter(change => change.component !== component || change.key !== field.key)
      return savedValue(field) === value ? others : [...others, { component, key: field.key, value }]
    })
    setError('')
    setMessage('')
  }

  const apply = async action => {
    if (operation) return
    setOperation(action)
    setError('')
    setMessage('')
    try {
      if (action === 'save') {
        setStatus(await api.updateSetup(changes))
        setChanges([])
        setMessage('Changes saved. Restart the affected services to load them.')
      } else {
        const result = await api.initializeSetup()
        setStatus(result)
        setInitialized(true)
        const count = Array.isArray(result.created) ? result.created.length : result.created
        setMessage(typeof count === 'number'
          ? `Setup complete. Copied ${count} missing ${count === 1 ? 'default' : 'defaults'}.`
          : 'Setup complete.')
      }
    } catch (err) {
      setError(err.body?.error || (action === 'save'
        ? `Could not save changes${errorStatus(err)}. Review your edits and try again.`
        : `Could not initialize setup${errorStatus(err)}. Try again.`))
    } finally {
      setOperation('')
    }
  }

  if (!status) return error
    ? <div className="setup-settings">
        <p className="hint hint--error" role="alert">{error}</p>
        <Button type="button" onClick={() => setAttempt(previous => previous + 1)}>Retry</Button>
      </div>
    : <p className="hint" role="status">Loading setup…</p>

  const missing = status.components.reduce((count, component) => count + component.fields.filter(field => field.missing).length, 0)
  const search = query.trim().toLowerCase()
  const visible = status.components.map(component => ({
    ...component,
    fields: component.fields.filter(field => {
      const inView = view === 'missing' ? field.missing : view === 'system' ? field.kind === 'system' : field.kind !== 'system'
      return inView && `${component.id} ${field.key} ${field.description}`.toLowerCase().includes(search)
    }),
  })).filter(component => component.fields.length)
  const profile = typeof status.profile === 'string' ? status.profile : status.profile?.name
  const busy = Boolean(operation)

  return <div className="setup-settings" aria-busy={busy}>
    <div className="setup-settings__toolbar">
      {profile && <h3>Environment profile <code>{profile}</code></h3>}
      <p className="hint">Initialize setup to copy missing defaults into this profile. You can run it again at any time.</p>
      <div className="setup-settings__actions">
        <Button type="button" variant="secondary" size="sm" disabled={busy} loading={operation === 'initialize'}
          onClick={() => apply('initialize')}>{initialized ? 'Re-run setup' : 'Initialize setup'}</Button>
        <Button type="button" variant="primary" size="sm" disabled={busy || !changes.length} loading={operation === 'save'}
          onClick={() => apply('save')}>Save changes{changes.length ? ` (${changes.length})` : ''}</Button>
      </div>
      <label className="field">
        <span className="field__label">Show</span>
        <select className="text-input" value={view} onChange={event => setView(event.target.value)}>
          <option value="missing">Missing fields ({missing})</option>
          <option value="features">Feature settings</option>
          <option value="system">System settings (read-only)</option>
        </select>
      </label>
      <label className="field">
        <span className="field__label">Find a setting</span>
        <input className="text-input" type="search" value={query} placeholder="Service, variable, or description"
          onChange={event => setQuery(event.target.value)} />
      </label>
      {error && <p className="hint hint--error" role="alert">{error}</p>}
      {message && <p className="hint" role="status">{message}</p>}
    </div>
    {visible.map(component => <section className="setup-settings__component" key={component.id} aria-label={component.id}>
      <h3>{component.id}</h3>
      <div className="setup-settings__fields">
        {component.fields.map(field => {
          const draft = changes.find(change => change.component === component.id && change.key === field.key)
          return <SetupField key={field.key} field={field} value={draft?.value ?? savedValue(field)} disabled={busy}
            onChange={value => edit(component.id, field, value)} />
        })}
      </div>
    </section>)}
    {!visible.length && <p className="hint" role="status">{search ? 'No matching settings.' : view === 'missing' ? 'No required fields are missing.' : 'No settings in this view.'}</p>}
  </div>
}

export default SetupSettings
