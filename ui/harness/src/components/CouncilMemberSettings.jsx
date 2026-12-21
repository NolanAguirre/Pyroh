import { Button, DevScope, FormInput, FormTextarea } from 'component-library'
import ModelPicker from '../common/ModelPicker'
import ProviderOptions from '../common/ProviderOptions'
import { providerLabel } from '../common/providers'
import { defaultSessionModel } from '../newSessionDefaults'
import CodexSettings from './CodexSettings'
import GrokSettings from './GrokSettings'
import ClaudeSettings from './ClaudeSettings'

const CouncilMemberSettings = ({ devId, member, providers, onChange, onRemove, removable }) => {
  const provider = providers.find(item => item.id === member.provider)
  const model = provider?.models?.find(item => item.id === member.model)
  const hasModels = Boolean(provider?.models?.length)
  const modelInputId = `council-model-${member.id}`
  const nameHintId = `council-name-hint-${member.id}`
  const promptHintId = `council-prompt-hint-${member.id}`
  const changeModel = (value, providerId = member.provider) => {
    if (providerId === member.provider && value === member.model) return
    const settings = member[providerId] || (providerId === 'codex'
      ? { sandbox: 'read-only', approvalPolicy: 'never', webSearch: 'cached' }
      : null)
    const { id, name, prompt } = member
    onChange({ id, name, prompt, provider: providerId, model: value,
      ...(settings ? { [providerId]: { ...settings, reasoningEffort: '' } } : {}),
    })
  }
  const changeProvider = (value) => {
    const next = providers.find(item => item.id === value)
    changeModel(defaultSessionModel(next)?.id || '', value)
  }

  return (
    <DevScope id={devId} state={{ member: member.id }}>
      <div className="council__member card-section column">
        <div className="council__row row">
          <strong className="council__member-name">{member.name?.trim() || member.id}</strong>
          <Button variant="ghost" size="sm" disabled={!removable} onClick={onRemove} devId="j5uip3q">Remove</Button>
        </div>
        <DevScope id="ll9pm9i">
          <label className="field">
            <span className="field__label">Display name (optional)</span>
            <FormInput className="council__input" type="text" maxLength={200} placeholder={member.id}
              aria-describedby={nameHintId} field={{ name: `council-name-${member.id}`, value: member.name ?? '',
                onChange: event => onChange({ ...member, name: event.target.value }),
              }} />
            <span id={nameHintId} className="hint">Member ID: {member.id}. Used as the display name when blank.</span>
          </label>
        </DevScope>
        <DevScope id="euo9a2y">
          <label className="field">
            <span className="field__label">Provider</span>
            <select id={`council-provider-${member.id}`} className="council__input" value={member.provider} onChange={event => changeProvider(event.target.value)}>
              {!provider && <option value={member.provider}>{providerLabel(member.provider) || 'Select a provider'}</option>}
              <ProviderOptions providers={providers} selected={member.provider} isUnavailable={item => !item.implemented} />
            </select>
          </label>
        </DevScope>
        <DevScope id="prw6isl">
          <div className="field">
            <label className="field__label" htmlFor={modelInputId}>Model</label>
            {hasModels ? (
              <ModelPicker id={modelInputId} provider={provider} value={member.model} onChange={changeModel} />
            ) : (
              <input id={modelInputId} className="council__input" value={member.model} maxLength={200}
                onChange={event => changeModel(event.target.value)} />
            )}
          </div>
        </DevScope>
        {member.provider === 'codex' && <CodexSettings devId="9onmlps" value={member.codex || {}} model={model} onChange={codex => onChange({ ...member, codex })} />}
        {member.provider === 'grok' && <GrokSettings devId="92e3afc" value={member.grok || {}} model={model} onChange={grok => onChange({ ...member, grok })} />}
        {member.provider === 'claude' && <ClaudeSettings devId="b8zryzq" value={member.claude || {}} model={model} onChange={claude => onChange({ ...member, claude })} />}
        <DevScope id="7dtqupt">
          <label className="field">
            <span className="field__label">Startup prompt (optional)</span>
            <FormTextarea className="council__input council__prompt council__prompt--member" maxLength={50000}
              aria-describedby={promptHintId} field={{ name: `council-prompt-${member.id}`, value: member.prompt ?? '',
                onChange: event => onChange({ ...member, prompt: event.target.value }),
              }} />
            <span id={promptHintId} className="hint">Sent once at the start of each member session. Leave blank for no added prompt.</span>
          </label>
        </DevScope>
        {provider?.error && <DevScope id="l607d0e"><p className="hint">{provider.error}{!hasModels && ' You can enter a model id directly.'}</p></DevScope>}
      </div>
    </DevScope>
  )
}

export default CouncilMemberSettings
