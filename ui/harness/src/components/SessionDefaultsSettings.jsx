import { useEffect, useState } from 'react'
import { Button, DropdownTypeahead, DropdownTypeaheadTrigger, DropdownTypeaheadMenu } from 'component-library'
import { useWorkspaceApi, useWorkspaceId } from '../common/workspaceApi'
import useProviders, { loadProviders } from '../useProviders'
import ProviderPicker from '../common/ProviderPicker'
import ProviderOptions from '../common/ProviderOptions'
import { modelLabel } from '../common/modelLabel'
import CodexSettings from './CodexSettings'
import GrokSettings from './GrokSettings'
import ClaudeSettings from './ClaudeSettings'
import { DEFAULT_CODEX_SETTINGS, DEFAULT_GROK_SETTINGS, DEFAULT_CLAUDE_SETTINGS, providerSessionDefaults } from '../newSessionDefaults'

const CONTEXTS = [
  { id: 'harness', label: 'New sessions in Harness', description: 'Starting settings for sessions opened in Harness, including keyboard shortcuts.' },
  { id: 'external', label: 'New sessions from API', description: 'Starting settings for API sessions, including Dev Inspector and CLI. Saved separately from Harness sessions.' },
]

const SessionDefaultsSettings = () => {
  const api = useWorkspaceApi()
  const [config, setConfig] = useState(null)
  const [editing, setEditing] = useState({})
  const workspaceId = useWorkspaceId()
  const providers = useProviders(workspaceId)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    Promise.all([api.getSessionDefaults(), loadProviders(workspaceId)])
      .then(([defaults]) => {
        if (cancelled) return
        setConfig(defaults)
      })
      .catch(err => { if (!cancelled) setError(err.message) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [reload])

  const change = (context, value) => {
    setConfig(previous => ({ ...previous, [context]: value }))
    setSaved(false)
  }

  const save = async () => {
    setSaving(true)
    setError('')
    setSaved(false)
    try {
      setConfig(await api.saveSessionDefaults(config))
      setSaved(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="session-defaults column">
      <p className="hint">Choose a default provider and save starting settings for each provider. Explicit caller choices take priority.</p>
      {loading ? <p className="hint" role="status">Loading session defaults…</p> : null}
      {config && !loading ? (
        <fieldset className="session-defaults__fields column" disabled={saving}>
          {CONTEXTS.map(context => {
            const preset = config[context.id]
            const editingProvider = editing[context.id] || preset.provider
            const value = providerSessionDefaults(preset, editingProvider, providers)
            const provider = providers.find(item => item.id === value.provider)
            const models = provider?.models || []
            const selectedModel = models.find(item => item.id === value.model)
              || models.find(item => item.isDefault) || models[0]
            const modelOptions = [
              { value: '', displayValue: 'Provider default' },
              ...(value.model && !models.some(item => item.id === value.model) ? [{ value: value.model, displayValue: modelLabel(value.model) }] : []),
              ...models.map(item => ({ value: item.id, displayValue: modelLabel(item) })),
            ]
            const update = next => change(context.id, {
              ...preset,
              ...(editingProvider === preset.provider ? next : {}),
              providers: { ...preset.providers, [editingProvider]: next },
            })

            return (
              <section key={context.id} className="session-defaults__preset card-section column" aria-label={`${context.label} defaults`}>
                <h3 className="session-defaults__heading">{context.label}</h3>
                <p className="hint">{context.description}</p>
                <div className="field">
                  <span className="field__label">Default provider</span>
                  <ProviderPicker label="Default provider" providers={providers} value={preset.provider} disabled={saving} onChange={next => {
                    setEditing(previous => ({ ...previous, [context.id]: editingProvider }))
                    const updated = { ...preset, ...providerSessionDefaults(preset, next, providers) }
                    delete updated[preset.provider]
                    change(context.id, updated)
                  }} />
                </div>
                <div className="field">
                  <span className="field__label">Edit provider settings</span>
                  <p className="hint">Editing settings does not change the default provider.</p>
                  <select className="text-input" aria-label="Edit provider settings" value={editingProvider}
                    onChange={event => {
                      const next = event.target.value
                      setEditing(previous => ({ ...previous, [context.id]: next }))
                    }}>
                    {!provider && <option value={editingProvider} disabled>{editingProvider} (unavailable)</option>}
                    <ProviderOptions providers={providers} selected={editingProvider} isUnavailable={() => false} />
                  </select>
                </div>
                <div className="field">
                  <span className="field__label">Model</span>
                  <DropdownTypeahead key={`${value.provider}:${value.model || ''}`} defaultValue={value.model || ''} options={modelOptions}
                    change={model => update({ ...value, model: model || null,
                      ...(value[value.provider] ? { [value.provider]: { ...value[value.provider], reasoningEffort: '' } } : {}),
                    })}>
                    <DropdownTypeaheadTrigger />
                    <DropdownTypeaheadMenu />
                  </DropdownTypeahead>
                </div>
                {value.provider === 'codex' ? <CodexSettings devId="defaultcodex" value={{ ...DEFAULT_CODEX_SETTINGS, reasoningEffort: '', ...value.codex }} model={selectedModel} onChange={codex => update({ ...value, codex })} /> : null}
                {value.provider === 'grok' ? <GrokSettings devId="defaultgrok" value={{ ...DEFAULT_GROK_SETTINGS, ...value.grok }} model={selectedModel} onChange={grok => update({ ...value, grok })} /> : null}
                {value.provider === 'claude' ? <ClaudeSettings devId="defaultclaude" value={{ ...DEFAULT_CLAUDE_SETTINGS, ...value.claude }} model={selectedModel} onChange={claude => update({ ...value, claude })} /> : null}
                {!provider || !provider.implemented || provider.error ? <p className="hint hint--warn">{provider?.error || `${value.provider} is unavailable.`}</p> : null}
              </section>
            )
          })}
          <div className="session-defaults__actions row">
            <Button type="button" variant="primary" loading={saving} disabled={saving} onClick={save}>Save defaults</Button>
            {saved ? <span className="hint" role="status">Defaults saved.</span> : null}
          </div>
        </fieldset>
      ) : null}
      {error ? <p className="hint hint--error" role="alert">{error}</p> : null}
      {error && !config && !loading ? <Button type="button" onClick={() => setReload(previous => previous + 1)}>Retry</Button> : null}
    </div>
  )
}

export default SessionDefaultsSettings
