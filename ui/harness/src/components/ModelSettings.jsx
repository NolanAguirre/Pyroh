import { useEffect, useRef, useState } from 'react'
import { Button } from 'component-library'
import api from '../api/index.js'
import ModelSettingTarget, { getModelSettingTargetError } from '../common/ModelSettingTarget'
import '../styles/model-settings.css'

const canonical = value => {
  if (!value || typeof value !== 'object') return JSON.stringify(value ?? null)
  return JSON.stringify(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
}

const describeTarget = (target, providers) => {
  if (!target) return 'No default configured'
  if (target.model === 'inherit') return 'Inherit from session'
  const provider = providers.find(item => item.id === target.provider)
  const model = provider?.models?.find(item => item.id === target.model)
  const options = target[target.provider]
  const details = options ? Object.entries(options).map(([key, value]) => `${key}: ${value || 'default'}`).join(', ') : ''
  return `${provider?.displayName || provider?.label || provider?.name || target.provider} / ${target.model ? model?.displayName || target.model : 'Provider default'}${details ? ` (${details})` : ''}`
}

const ModelSettings = ({ workspaceId }) => {
  const [config, setConfig] = useState(null)
  const [providers, setProviders] = useState([])
  const [changes, setChanges] = useState({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const request = useRef(null)

  useEffect(() => {
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setConfig(null)
    setChanges({})
    setSaved(false)
    setSaving(false)
    setError('')
    Promise.all([api.getModelSettings(workspaceId, { signal: controller.signal }), api.getProviders(workspaceId)])
      .then(([body, catalog]) => {
        if (controller.signal.aborted) return
        setConfig(body)
        setProviders(catalog.providers || [])
      })
      .catch(err => { if (!controller.signal.aborted) setError(err.message || String(err)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [workspaceId, reload])

  const change = (id, value) => {
    setChanges(previous => {
      const next = { ...previous }
      if (canonical(value) === canonical(config.values?.[id])) delete next[id]
      else next[id] = value
      return next
    })
    setSaved(false)
    setError('')
  }

  const settings = config?.settings || []
  const groups = [...new Set(settings.map(setting => setting.group || setting.pluginId || 'Models'))]
  const changedIds = Object.keys(changes)
  const invalid = settings.some(setting => Object.hasOwn(changes, setting.id) && changes[setting.id] !== null && getModelSettingTargetError(changes[setting.id], setting))

  const save = async () => {
    if (saving || !changedIds.length || invalid) return
    const controller = request.current
    setSaving(true)
    setSaved(false)
    setError('')
    try {
      const result = await api.patchModelSettings(workspaceId, changes, { signal: controller.signal })
      const body = Array.isArray(result?.settings) && result?.values ? result : await api.getModelSettings(workspaceId, { signal: controller.signal })
      if (controller.signal.aborted) return
      setConfig(body)
      setChanges({})
      setSaved(true)
    } catch (err) {
      if (!controller.signal.aborted) setError(err.message || String(err))
    } finally {
      if (!controller.signal.aborted) setSaving(false)
    }
  }

  return (
    <div className="model-settings column" aria-busy={loading || saving}>
      <p className="hint">Choose models for registered settings{workspaceId ? ' in this workspace' : ''}. Reset removes an override and restores its default when saved.</p>
      {loading ? <p className="hint" role="status">Loading model settings…</p> : null}
      {!loading && config ? (
        <fieldset className="model-settings__fields column" disabled={saving}>
          {groups.map(group => {
            return (
              <section key={group} className="model-settings__group column" aria-label={group}>
                <h3 className="model-settings__heading">{group}</h3>
                <div className="model-settings__cards">
                  {settings.filter(setting => (setting.group || setting.pluginId || 'Models') === group).map(setting => {
                    const changed = Object.hasOwn(changes, setting.id)
                    const override = changed ? changes[setting.id] : config.values?.[setting.id]
                    const value = changed ? changes[setting.id] ?? setting.default : setting.value ?? override ?? setting.default
                    return (
                      <section key={setting.id} className="model-settings__card card-section column" aria-label={setting.label}>
                        <div className="model-settings__title row">
                          <h4 className="model-settings__heading">{setting.label}</h4>
                          <Button type="button" size="sm" disabled={saving || override == null} onClick={() => change(setting.id, null)} aria-label={`Reset ${setting.label}`}>Reset</Button>
                        </div>
                        {setting.description ? <p className="hint">{setting.description}</p> : null}
                        {setting.mode ? <p className="hint">Mode: {setting.mode}</p> : null}
                        <p className="hint model-settings__default">Default: {describeTarget(setting.default, providers)}</p>
                        <p className="hint">{changed ? 'Unsaved change' : override == null ? 'Using default' : 'Override saved'}</p>
                        <ModelSettingTarget value={value} onChange={next => change(setting.id, next)} providers={providers} allowInherit={setting.allowInherit} supportedProviders={setting.supportedProviders} mode={setting.mode} disabled={saving} label={setting.label} devId={`modelsetting-${setting.id}`} />
                      </section>
                    )
                  })}
                </div>
              </section>
            )
          })}
          {!settings.length ? <p className="hint">No model settings are registered.</p> : null}
          {settings.length ? (
            <div className="model-settings__actions row">
              <Button type="button" variant="primary" loading={saving} disabled={saving || !changedIds.length || invalid} onClick={save}>Save model settings</Button>
              {saved ? <span className="hint" role="status">Model settings saved.</span> : null}
            </div>
          ) : null}
        </fieldset>
      ) : null}
      {error ? <p className="hint hint--error" role="alert">{error}</p> : null}
      {error && !loading && !config ? <Button type="button" onClick={() => setReload(previous => previous + 1)}>Retry</Button> : null}
    </div>
  )
}

export default ModelSettings
