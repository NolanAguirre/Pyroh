import { Button, DevScope, DropdownTypeahead, DropdownTypeaheadMenu, DropdownTypeaheadTrigger } from 'component-library'
import ProviderPicker from '../../common/ProviderPicker'
import { modelLabel } from '../../common/modelLabel'

// DropdownTypeahead reads child.type on every child, so a `false` child from
// `{!disabled && <Menu />}` crashes it. Drop the menu by branching instead.
const TargetDropdown = ({ disabled, ...rest }) => {
  if (disabled) return <DropdownTypeahead {...rest}><DropdownTypeaheadTrigger disabled /></DropdownTypeahead>
  return (
    <DropdownTypeahead {...rest}>
      <DropdownTypeaheadTrigger />
      <DropdownTypeaheadMenu />
    </DropdownTypeahead>
  )
}

const NewChatTarget = ({ providers, provider, model, onProvider, onModel, modes, targetMode, onTargetMode, workflow, disabled = false }) => {
  const usesWorkflow = workflow?.enabled
  const summarizing = workflow?.summarizing
  const providerLabel = summarizing ? 'Summarizer provider' : 'Spawn provider'
  const showTarget = !usesWorkflow || workflow.choice === 'custom'
  const current = providers.find((item) => item.id === provider)
  const listed = (current?.models || []).map((entry) => ({
    value: entry.id,
    displayValue: modelLabel(entry),
  }))
  const withCurrent = model && !listed.some((option) => option.value === model)
    ? [{ value: model, displayValue: `${modelLabel(model)} (unavailable)` }, ...listed]
    : listed
  const modelOptions = [{ value: '', displayValue: 'Provider default' }, ...withCurrent]
  const choices = [
    { value: 'default', displayValue: summarizing ? 'Use default summarizer' : 'Use workflow default' },
    ...(workflow?.allowInherit ? [{ value: 'inherit', displayValue: 'Inherit parent' }] : []),
    { value: 'custom', displayValue: summarizing ? 'Choose for this summary' : 'Choose for this run' },
  ]
  const modeOptions = (modes || [])
    .filter((item) => item.kind === 'turn')
    .map((item) => ({ value: item.id, displayValue: item.label }))

  return (
    <DevScope id="n8k3p1w" state={{ provider, model, targetMode }}>
      <div className="composer__spawn">
        {usesWorkflow && (
          <div className="field composer__spawn-field">
            <span className="field__label">{summarizing ? 'Summarizer' : 'Run target'}</span>
            <TargetDropdown key={workflow.choice} defaultValue={workflow.choice} options={choices} change={workflow.choose} disabled={disabled} />
          </div>
        )}
        {onTargetMode && (
          <DevScope id="n5t9r3m" state={{ targetMode }}>
            <div className="field composer__spawn-field">
              <span className="field__label">Continuation mode</span>
              <TargetDropdown defaultValue={targetMode} options={modeOptions} change={onTargetMode} disabled={disabled} />
            </div>
          </DevScope>
        )}
        {showTarget && <DevScope id="n2v6h4q" state={{ provider }}>
          <div className="field composer__spawn-field">
            <span className="field__label">{providerLabel}</span>
            <ProviderPicker
              value={provider}
              providers={providers}
              onChange={onProvider}
              disabled={disabled}
              label={providerLabel}
            />
          </div>
        </DevScope>}
        {showTarget && <DevScope id="n7m1c5d" state={{ model }}>
          <div className="field composer__spawn-field">
            <span className="field__label">{summarizing ? 'Summarizer model' : 'Spawn model'}</span>
            <TargetDropdown key={`${provider}:${model || ''}`} defaultValue={model || ''} options={modelOptions} change={onModel} disabled={disabled} />
          </div>
        </DevScope>}
        {usesWorkflow && (
          <p className="hint" role="status">
            {summarizing && workflow.choice === 'custom' ? 'These choices apply only to this summary.' : workflow.choice === 'inherit' ? workflow.inheritLabel : workflow.notice}
          </p>
        )}
        {usesWorkflow && workflow.loadError && <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={workflow.reload}>Reload default</Button>}
        {usesWorkflow && workflow.error && <p className="hint hint--error" role="alert">{workflow.error}</p>}
        {showTarget && provider && !current ? <p className="hint hint--warn">{provider} is unavailable for this mode.</p> : null}
        {showTarget && model && !listed.some(option => option.value === model) ? <p className="hint hint--warn">{model} is no longer in the provider catalog.</p> : null}
        {showTarget && current?.error ? <p className="hint hint--error">{current.error}</p> : null}
        {showTarget && current && current.implemented === false ? (
          <p className="hint hint--warn">This provider is not implemented yet.</p>
        ) : null}
      </div>
    </DevScope>
  )
}

export default NewChatTarget
