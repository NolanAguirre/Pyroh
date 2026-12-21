import { Button, CheckboxDisplay, DevScope } from 'component-library'
import { providerLabel } from '../common/providers'
import { modelLabel } from '../common/modelLabel'

const isUnavailable = (item) => !item || item.implemented === false || Boolean(item.error)
const defaultModel = (provider) => (provider?.models?.find(item => item.isDefault) || provider?.models?.[0])?.id || ''

const VisionModeSettings = ({ devId, settings, limits, providers, frozen, valid, dirty, onChange, onSave }) => {
  const { implementer } = settings
  const provider = providers.find(item => item.id === implementer.provider)
  const providerUnavailable = isUnavailable(provider)
  const models = provider?.models || []
  const missingModel = Boolean(implementer.model && !models.some(item => item.id === implementer.model))
  const loaded = providers.length > 0
  const changeProvider = (id) => onChange({ ...settings,
    implementer: { provider: id, model: defaultModel(providers.find(item => item.id === id)) },
  })

  return (
    <DevScope id={devId} state={{ provider: implementer.provider || undefined, model: implementer.model || undefined, cycles: settings.cycleCount }}>
      <fieldset className="vision-mode__settings card-section column" disabled={frozen} inert={frozen}>
        <legend>Implementer and cycles</legend>
        <div className="vision-mode__fields">
          <DevScope id="j5t0qsg">
            <label className="field">
              <span className="field__label">Implementer provider</span>
              <select className="vision-mode__input" value={implementer.provider} onChange={event => changeProvider(event.target.value)}>
                {!implementer.provider ? <option value="" disabled>Choose a provider</option> : null}
                {implementer.provider && !provider ? <option value={implementer.provider} disabled>{implementer.provider} (unavailable)</option> : null}
                {providers.map(item => {
                  return <option key={item.id} value={item.id} disabled={isUnavailable(item)}>{item.displayName || item.label || item.name || providerLabel(item.id)}{isUnavailable(item) ? ' (unavailable)' : ''}</option>
                })}
              </select>
            </label>
          </DevScope>
          <DevScope id="m9c3hxa">
            <label className="field">
              <span className="field__label">Implementer model</span>
              <select className="vision-mode__input" value={implementer.model} disabled={providerUnavailable}
                onChange={event => onChange({ ...settings, implementer: { ...implementer, model: event.target.value } })}>
                {!implementer.model ? <option value="" disabled>Choose a model</option> : null}
                {missingModel ? <option value={implementer.model} disabled>{modelLabel(implementer.model)} (unavailable)</option> : null}
                {models.map(item => {
                  return <option key={item.id} value={item.id}>{modelLabel(item)}</option>
                })}
              </select>
            </label>
          </DevScope>
          <DevScope id="w1d7zok">
            <div className="vision-mode__cycles vision-mode__row row">
              <label className="field">
                <span className="field__label">Cycles per run ({limits.minimum} to {limits.maximum})</span>
                <input className="vision-mode__input" type="number" step={1} min={limits.minimum} max={limits.maximum}
                  value={settings.cycleCount} disabled={settings.completeVision}
                  onChange={event => onChange({ ...settings, cycleCount: Number(event.target.value) })} />
              </label>
              <CheckboxDisplay label="Complete vision" checked={settings.completeVision} disabled={frozen}
                toggle={() => onChange({ ...settings, completeVision: !settings.completeVision })} />
            </div>
          </DevScope>
        </div>
        {settings.completeVision && <p className="hint">Cycles continue without a fixed limit until the council agrees the vision is complete.</p>}
        {loaded && implementer.provider && providerUnavailable ? <p className="hint hint--warn">{provider?.error || `${implementer.provider} is unavailable.`} The stored choice is preserved.</p> : null}
        {loaded && !providerUnavailable && missingModel ? <p className="hint hint--warn">The stored model is unavailable. Choose another model or keep the stored choice.</p> : null}
        {loaded && !providerUnavailable && !implementer.model ? <p className="hint hint--warn">Choose an implementer model.</p> : null}
        <p className="hint">Council members and their summarizers come from Council settings. Each summarizer uses its member's provider and model.</p>
        <div className="vision-mode__row row">
          <Button disabled={!valid || frozen} onClick={onSave} devId="y6b4nru">Save settings</Button>
          {dirty ? <p className="hint hint--warn" role="status">Unsaved changes. A run uses the saved settings.</p> : null}
        </div>
      </fieldset>
    </DevScope>
  )
}

export default VisionModeSettings
