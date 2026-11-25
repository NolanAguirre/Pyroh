import { Button, DevScope, DropdownTypeahead, DropdownTypeaheadMenu, DropdownTypeaheadTrigger } from 'component-library'
import ProviderPicker from '../../common/ProviderPicker'

const NewChatTarget = ({ providers, provider, model, onProvider, onModel, modes, targetMode, onTargetMode, workflow, disabled = false }) => {
  const usesWorkflow = workflow?.enabled
  const showTarget = !usesWorkflow || workflow.choice === 'custom'
  const current = providers.find((item) => item.id === provider)
  const listed = (current?.models || []).map((entry) => ({
    value: entry.id,
    displayValue: entry.displayName || entry.id,
  }))
  const withCurrent = model && !listed.some((option) => option.value === model)
    ? [{ value: model, displayValue: `${model} (unavailable)` }, ...listed]
    : listed
  const modelOptions = [{ value: '', displayValue: 'Provider default' }, ...withCurrent]
  const choices = [
    { value: 'default', displayValue: 'Use workflow default' },
    ...(workflow?.allowInherit ? [{ value: 'inherit', displayValue: 'Inherit parent' }] : []),
    { value: 'custom', displayValue: 'Choose for this run' },
  ]
  const modeOptions = (modes || [])
    .filter((item) => item.kind === 'turn')
    .map((item) => ({ value: item.id, displayValue: item.label }))

  return (
    <DevScope id="n8k3p1w" state={{ provider, model, targetMode }}>
      <div className="composer__spawn">
        {usesWorkflow && (
          <div className="field composer__spawn-field">
            <span className="field__label">Run target</span>
            <DropdownTypeahead key={workflow.choice} defaultValue={workflow.choice} options={choices} change={workflow.choose}>
              <DropdownTypeaheadTrigger disabled={disabled} />
              {!disabled && <DropdownTypeaheadMenu />}
            </DropdownTypeahead>
          </div>
        )}
        {onTargetMode && (
          <DevScope id="n5t9r3m" state={{ targetMode }}>
            <div className="field composer__spawn-field">
              <span className="field__label">Spawn mode</span>
              <DropdownTypeahead
                defaultValue={targetMode}
                options={modeOptions}
                change={onTargetMode}
              >
                <DropdownTypeaheadTrigger disabled={disabled} />
                {!disabled && <DropdownTypeaheadMenu />}
              </DropdownTypeahead>
            </div>
          </DevScope>
        )}
        {showTarget && <DevScope id="n2v6h4q" state={{ provider }}>
          <div className="field composer__spawn-field">
            <span className="field__label">Spawn provider</span>
            <ProviderPicker
              value={provider}
              providers={providers}
              onChange={onProvider}
              disabled={disabled}
              label="Spawn provider"
            />
          </div>
        </DevScope>}
        {showTarget && <DevScope id="n7m1c5d" state={{ model }}>
          <div className="field composer__spawn-field">
            <span className="field__label">Spawn model</span>
            <DropdownTypeahead
              key={`${provider}:${model || ''}`}
              defaultValue={model || ''}
              options={modelOptions}
              change={onModel}
            >
              <DropdownTypeaheadTrigger disabled={disabled} />
              {!disabled && <DropdownTypeaheadMenu />}
            </DropdownTypeahead>
          </div>
        </DevScope>}
        {usesWorkflow && <p className="hint" role="status">{workflow.choice === 'inherit' ? workflow.inheritLabel : workflow.notice}</p>}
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
