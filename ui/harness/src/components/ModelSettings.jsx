import { useEffect, useRef, useState } from 'react'
import { Button } from 'component-library'
import api from '../api/index.js'
import { useWorkspaceId } from '../common/workspaceApi'
import { providerLabel } from '../common/providers'
import { modelLabel } from '../common/modelLabel'
import useProviders, { loadProviders } from '../useProviders'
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
  return `${provider?.displayName || provider?.label || provider?.name || providerLabel(target.provider)} / ${modelLabel(model || target.model) || 'Provider default'}`
}

const ModelSettings = ({ workspaceId: selectedId }) => {
  const currentId = useWorkspaceId()
  const workspaceId = selectedId || currentId
  const [config, setConfig] = useState(null)
  const providers = useProviders(workspaceId)
  const [changes, setChanges] = useState({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const request = useRef(null)

  useEffect(() => {
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setConfig(null)
    setChanges({})
    setFeedback(null)
    setSaving(null)
    setError('')
    Promise.all([api.getModelSettings(workspaceId, { signal: controller.signal }), loadProviders(workspaceId)])
      .then(([body]) => {
        if (controller.signal.aborted) return
        setConfig(body)
      })
      .catch(err => { if (!controller.signal.aborted) setError(err.message || String(err)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [workspaceId, reload])

  const change = (setting, value) => {
    const { id } = setting
    const stored = config.values?.[id]
    const original = value === null ? stored : stored ?? setting.default
    setChanges(previous => {
      const next = { ...previous }
      if (canonical(value) === canonical(original)) delete next[id]
      else next[id] = value
      return next
    })
    setFeedback(previous => previous?.id && previous.id !== id ? previous : null)
  }

  const settings = config?.settings || []
  const changedIds = Object.keys(changes)
  const invalidIds = new Set(settings
    .filter(setting => getModelSettingTargetError(changes[setting.id], setting))
    .map(setting => setting.id))
  const savingAll = saving?.id === null

  const save = async (id = null) => {
    const ids = id === null ? changedIds : [id]
    if (saving || !ids.length || ids.some(key => invalidIds.has(key) || !Object.hasOwn(changes, key))) return
    const patch = id === null ? changes : { [id]: changes[id] }
    const controller = request.current
    setSaving({ id })
    setFeedback(null)
    try {
      const result = await api.patchModelSettings(workspaceId, patch)
      const body = Array.isArray(result?.settings) && result?.values ? result : await api.getModelSettings(workspaceId, { signal: controller.signal })
      if (controller.signal.aborted) return
      setConfig(body)
      setChanges(previous => {
        const next = { ...previous }
        for (const key of ids) delete next[key]
        return next
      })
      setFeedback({ id })
    } catch (err) {
      if (!controller.signal.aborted) setFeedback({ id, error: err.message || String(err) })
    } finally {
      if (!controller.signal.aborted) setSaving(null)
    }
  }

  return (
    <div className="model-settings column" aria-busy={loading || Boolean(saving)}>
      <p className="hint">Choose models for workflows and background tasks. Reset restores the default when saved.</p>
      {loading ? <p className="hint" role="status">Loading model settings…</p> : null}
      {!loading && config ? (
        <fieldset className="model-settings__fields column" disabled={savingAll}>
          <div className="model-settings__cards">
            {settings.map(setting => {
              const changed = Object.hasOwn(changes, setting.id)
              const savingCard = saving?.id === setting.id
              const cardFeedback = feedback?.id === setting.id ? feedback : null
              const override = changed ? changes[setting.id] : config.values?.[setting.id]
              const value = changed ? changes[setting.id] ?? setting.default : setting.value ?? override ?? setting.default
              const group = setting.group || 'Other models'
              let status = override != null ? 'Override saved' : cardFeedback ? 'Default restored' : 'Using default'
              if (changed) status = 'Unsaved'
              if (invalidIds.has(setting.id)) status = 'Invalid target'
              if (cardFeedback?.error) status = 'Save failed'
              return (
                <details key={setting.id} className="model-settings__card card-section">
                  <summary className="model-settings__summary">
                    <span className="model-settings__context row">
                      {group !== setting.label ? <span>{group}</span> : null}
                      <span className={changed ? 'model-settings__status' : undefined} role="status">{status}</span>
                    </span>
                    <h3 className="model-settings__heading">{setting.label}</h3>
                    <span className="hint">{describeTarget(value, providers)}</span>
                  </summary>
                  <div className="model-settings__editor column">
                    <ModelSettingTarget value={value} onChange={next => change(setting, next)} providers={providers} allowInherit={setting.allowInherit} supportedProviders={setting.supportedProviders} reasoningOnly={setting.reasoningOnly} mode={setting.mode} disabled={savingAll || savingCard} label={setting.label} devId={`modelsetting-${setting.id}`} />
                    {setting.description ? <p className="hint">{setting.description}</p> : null}
                    {override != null ? <p className="hint">Default: {describeTarget(setting.default, providers)}</p> : null}
                    {cardFeedback?.error ? <p className="hint hint--error" role="alert">{cardFeedback.error}</p> : null}
                    <div className="model-settings__actions row">
                      <Button type="button" size="sm" disabled={savingAll || savingCard || override == null} onClick={() => change(setting, null)} aria-label={`Reset ${setting.label}`}>Reset</Button>
                      {changed ? (
                        <Button type="button" size="sm" variant="primary" loading={savingCard} disabled={Boolean(saving) || invalidIds.has(setting.id)} onClick={() => save(setting.id)} aria-label={`Save ${setting.label}`}>Save</Button>
                      ) : null}
                    </div>
                  </div>
                </details>
              )
            })}
          </div>
          {!settings.length ? <p className="hint">No model settings are registered.</p> : null}
          {settings.length ? (
            <div className="model-settings__actions row">
              <Button type="button" variant="primary" loading={savingAll} disabled={Boolean(saving) || !changedIds.length || invalidIds.size > 0} onClick={() => save()}>Save all changes</Button>
              {feedback?.id === null && feedback.error ? <span className="hint hint--error" role="alert">{feedback.error}</span> : null}
              {feedback?.id === null && !feedback.error ? <span className="hint" role="status">Model settings saved.</span> : null}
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
