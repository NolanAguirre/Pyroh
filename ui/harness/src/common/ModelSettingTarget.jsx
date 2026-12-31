import CodexSettings from '../components/CodexSettings'
import GrokSettings from '../components/GrokSettings'
import ClaudeSettings from '../components/ClaudeSettings'
import { providerLabel, providerModeError } from './providers'
import ProviderOptions from './ProviderOptions'
import { modelLabel } from './modelLabel'
import { reasoningChoices } from './reasoningChoices'
import { DEFAULT_CODEX_SETTINGS, DEFAULT_GROK_SETTINGS, DEFAULT_CLAUDE_SETTINGS } from '../newSessionDefaults'
import '../styles/model-settings.css'

export const getModelSettingTargetError = (value, { allowInherit = false, supportedProviders, mode } = {}) => {
  if (!value) return ''
  if (value.model === 'inherit') return allowInherit ? '' : 'Inherit is not allowed for this setting.'
  if (!value.provider) return 'Choose a provider.'
  const modeError = providerModeError(value.provider, mode)
  if (modeError) return modeError
  if (supportedProviders && !supportedProviders.includes(value.provider)) return 'This provider is not supported for this setting.'
  return ''
}

const ModelSettingTarget = ({ value, onChange, providers = [], allowInherit = false, supportedProviders, reasoningOnly = false, mode, disabled = false, label = 'Model target', devId = 'modelsettingtarget' }) => {
  const inherited = value?.model === 'inherit'
  const restrictions = { allowInherit, supportedProviders, mode }
  const provider = providers.find(item => item.id === value?.provider)
  const providerUnavailable = !provider || provider.implemented === false || Boolean(provider.error)
  const permittedProviders = providers.filter(item => !getModelSettingTargetError({ provider: item.id, model: null }, restrictions))
  const models = provider?.models || []
  const missingModel = Boolean(value?.model && !inherited && !models.some(item => item.id === value.model))
  const selectedModel = value?.model ? models.find(item => item.id === value.model) : models.find(item => item.isDefault) || models[0]
  const effort = value?.[value?.provider]?.reasoningEffort
  const supportedEfforts = selectedModel?.supportedReasoningEfforts || []
  const unavailableEffort = effort && !supportedEfforts.some(item => item.reasoningEffort === effort)
  const controlModel = unavailableEffort
    ? { ...selectedModel, supportedReasoningEfforts: [...supportedEfforts, { reasoningEffort: effort }] }
    : selectedModel
  const error = getModelSettingTargetError(value, restrictions)
  const selection = inherited ? 'inherit' : value?.provider || ''
  const storedProviderUnavailable = value?.provider && !permittedProviders.some(item => item.id === value.provider)
  const updateOptions = (key, options) => {
    if (!disabled) onChange({ ...value, [key]: options })
  }

  return (
    <fieldset className="model-setting-target column" disabled={disabled} aria-label={label}>
      <label className="field model-setting-target__field">
        <span className="field__label">Provider</span>
        <select className="model-setting-target__select" value={selection} onChange={event => {
          const next = event.target.value
          onChange(next === 'inherit' ? { model: 'inherit' } : { provider: next, model: null })
        }}>
          {!selection ? <option value="" disabled>Choose a provider</option> : null}
          {allowInherit ? <option value="inherit">Inherit from session</option> : null}
          {inherited && !allowInherit ? <option value="inherit" disabled>Inherit (not allowed)</option> : null}
          {!inherited && storedProviderUnavailable ? <option value={value.provider} disabled>{providerLabel(value.provider)} (unavailable)</option> : null}
          <ProviderOptions providers={permittedProviders} selected={selection} />
        </select>
      </label>
      {!inherited && value?.provider ? (
        <label className="field model-setting-target__field">
          <span className="field__label">Model</span>
          <select className="model-setting-target__select" value={value.model || ''} disabled={providerUnavailable || Boolean(error)} onChange={event => {
            if (reasoningOnly) return onChange({ provider: value.provider, model: event.target.value || null })
            const options = value[value.provider]
            onChange({ ...value, model: event.target.value || null, ...(options ? { [value.provider]: { ...options, reasoningEffort: '' } } : {}) })
          }}>
            <option value="">Provider default</option>
            {missingModel ? <option value={value.model} disabled>{modelLabel(value.model)} (unavailable)</option> : null}
            {models.map(item => {
              return <option key={item.id} value={item.id}>{modelLabel(item)}</option>
            })}
          </select>
        </label>
      ) : null}
      {reasoningOnly && !inherited && !providerUnavailable && !error && (supportedEfforts.length > 0 || effort) ? (
        <label className="field model-setting-target__field">
          <span className="field__label">Reasoning effort</span>
          <select className="model-setting-target__select" value={effort || ''} onChange={event => {
            const reasoningEffort = event.target.value
            const { provider, model } = value
            onChange(reasoningEffort ? { provider, model, [provider]: { reasoningEffort } } : { provider, model })
          }}>
            {reasoningChoices(selectedModel).map(choice => {
              return <option key={choice.value} value={choice.value}>{choice.value ? choice.displayValue : 'No override'}</option>
            })}
            {unavailableEffort ? <option value={effort} disabled>{effort} (unavailable)</option> : null}
          </select>
        </label>
      ) : null}
      {reasoningOnly && selectedModel && !providerUnavailable && !error && !supportedEfforts.length && !effort ? (
        <p className="hint">This provider offers no reasoning levels for the selected model.</p>
      ) : null}
      {!reasoningOnly && !inherited && !providerUnavailable && !error ? (
        <div className="model-setting-target__options">
          {value.provider === 'codex' ? <CodexSettings devId={`${devId}codex`} value={{ ...DEFAULT_CODEX_SETTINGS, reasoningEffort: '', ...value.codex }} model={controlModel} onChange={options => updateOptions('codex', options)} /> : null}
          {value.provider === 'grok' ? <GrokSettings devId={`${devId}grok`} value={{ ...DEFAULT_GROK_SETTINGS, ...value.grok }} model={controlModel} onChange={options => updateOptions('grok', options)} /> : null}
          {value.provider === 'claude' ? <ClaudeSettings devId={`${devId}claude`} value={{ ...DEFAULT_CLAUDE_SETTINGS, ...value.claude }} model={controlModel} onChange={options => updateOptions('claude', options)} /> : null}
        </div>
      ) : null}
      {error ? <p className="hint hint--warn" role="status">{error}</p> : null}
      {!inherited && value?.provider && providerUnavailable ? <p className="hint hint--warn">{provider?.error || `${value.provider} is unavailable.`} The stored choice is preserved.</p> : null}
      {missingModel ? <p className="hint hint--warn">The stored model is unavailable. Choose another model or keep the stored choice.</p> : null}
    </fieldset>
  )
}

export default ModelSettingTarget
