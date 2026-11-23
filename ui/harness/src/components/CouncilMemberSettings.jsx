import { Button, DevScope } from 'component-library'
import CodexSettings from './CodexSettings'
import GrokSettings from './GrokSettings'
import ClaudeSettings from './ClaudeSettings'

const CouncilMemberSettings = ({ devId, member, providers, onChange, onRemove, removable }) => {
  const provider = providers.find(item => item.id === member.provider)
  const model = provider?.models?.find(item => item.id === member.model)
  const modelList = `council-models-${member.id}`
  const changeProvider = (value) => {
    const next = providers.find(item => item.id === value)
    onChange({ id: member.id, provider: value, model: next?.models?.[0]?.id || '',
      ...(value === 'codex' ? { codex: { sandbox: 'read-only', approvalPolicy: 'never', webSearch: 'cached' } } : {}),
    })
  }

  return (
    <DevScope id={devId} state={{ member: member.id }}>
      <div className="council__member card-section">
        <div className="council__row row">
          <strong>{member.id}</strong>
          <Button variant="ghost" size="sm" disabled={!removable} onClick={onRemove}>Remove</Button>
        </div>
        <DevScope id="euo9a2y">
          <label className="field">
            <span className="field__label">Provider</span>
            <select className="council__input" value={member.provider} onChange={event => changeProvider(event.target.value)}>
              {!provider && <option value={member.provider}>{member.provider || 'Select a provider'}</option>}
              {providers.map(item => <option key={item.id} value={item.id} disabled={!item.implemented}>{item.id}</option>)}
            </select>
          </label>
        </DevScope>
        <DevScope id="prw6isl">
          <label className="field">
            <span className="field__label">Model</span>
            <input className="council__input" list={modelList} value={member.model} maxLength={200}
              onChange={event => onChange({ ...member, model: event.target.value,
                ...(member[member.provider] ? { [member.provider]: { ...member[member.provider], reasoningEffort: '' } } : {}),
              })} />
            <datalist id={modelList}>
              {(provider?.models || []).map(item => <option key={item.id} value={item.id}>{item.displayName || item.id}</option>)}
            </datalist>
          </label>
        </DevScope>
        {member.provider === 'codex' && <CodexSettings devId="9onmlps" value={member.codex || {}} model={model} onChange={codex => onChange({ ...member, codex })} />}
        {member.provider === 'grok' && <GrokSettings devId="92e3afc" value={member.grok || {}} model={model} onChange={grok => onChange({ ...member, grok })} />}
        {member.provider === 'claude' && <ClaudeSettings devId="b8zryzq" value={member.claude || {}} model={model} onChange={claude => onChange({ ...member, claude })} />}
        {provider?.error && <p className="hint">{provider.error} You can enter a model id directly.</p>}
      </div>
    </DevScope>
  )
}

export default CouncilMemberSettings
