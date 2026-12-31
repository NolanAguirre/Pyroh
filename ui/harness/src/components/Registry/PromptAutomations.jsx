import { useState } from 'react'
import { Badge, Button, Card, CardHeader, CardSection, CheckboxDisplay, FormInput, SelectDisplay, randomUUID } from 'component-library'
import { useWorkspaceApi } from '../../common/workspaceApi'
import usePromptAutomations from './usePromptAutomations'
import './PromptAutomations.css'

const blankRule = () => ({
  id: `automation_${randomUUID()}`,
  name: '',
  enabled: true,
  phrase: '',
  arguments: [],
  event: 'run.completed',
  program: '',
  programArgs: [],
  timeoutMs: 60000,
})

const TextField = ({ label, value, onChange, disabled, ...props }) => {
  return <label className="prompt-automations__field">{label}<FormInput {...props} field={{ value, onChange: event => onChange(event.target.value) }} disabled={disabled} /></label>
}

const Choice = ({ label, value, items, onChange, disabled }) => {
  return (
    <label className="prompt-automations__field">
      {label}
      <SelectDisplay
        aria-label={label}
        selected={String(items.findIndex(item => item.id === value))}
        options={items.map((item, index) => ({ value: String(index), displayValue: item.label }))}
        select={selected => onChange(items[Number(selected)]?.id || value)}
        disabled={disabled}
      />
    </label>
  )
}

const AutomationEditor = ({ initial, events, argumentTypes, onSaved, onCancel }) => {
  const api = useWorkspaceApi()
  const [draft, setDraft] = useState(() => ({ ...initial, arguments: [...initial.arguments], programArgs: [...initial.programArgs] }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const change = (key, value) => setDraft(current => ({ ...current, [key]: value }))
  const changeArgument = (index, key, value) => setDraft(current => ({
    ...current,
    arguments: current.arguments.map((argument, position) => position === index ? { ...argument, [key]: value } : argument),
  }))
  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const { rule } = await api.savePromptAutomation(draft)
      onSaved(rule)
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }
  const example = ['automatically run', draft.phrase || '<phrase>', ...draft.arguments.map(argument => `<${argument.name || argument.type}>`)].join(' ')

  return (
    <Card>
      <CardHeader><strong>{initial.name ? 'Edit automation' : 'New automation'}</strong></CardHeader>
      <CardSection>
        <div className="prompt-automations__editor column">
          <div className="prompt-automations__fields row">
            <TextField label="Name" value={draft.name} onChange={value => change('name', value)} disabled={saving} placeholder="Deploy a service" />
            <TextField label="Phrase after automatically run" value={draft.phrase} onChange={value => change('phrase', value)} disabled={saving} placeholder="deploy service" />
            <Choice label="Run when" value={draft.event} items={events} onChange={value => change('event', value)} disabled={saving} />
          </div>
          <CheckboxDisplay label="Enabled" checked={draft.enabled} toggle={() => change('enabled', !draft.enabled)} disabled={saving} />
          <div className="prompt-automations__section column">
            <strong>Captured arguments</strong>
            <p className="hint">Arguments follow the phrase in this order. Word takes one word. Number takes a number. Text takes a quoted string or the rest of the line and must be last. Leave this empty for an exact phrase.</p>
            {draft.arguments.map((argument, index) => (
              <div key={index} className="prompt-automations__fields row">
                <TextField label={`Argument ${index + 1} name`} value={argument.name} onChange={value => changeArgument(index, 'name', value)} disabled={saving} placeholder="service" />
                <Choice label={`Argument ${index + 1} type`} value={argument.type} items={argumentTypes} onChange={value => changeArgument(index, 'type', value)} disabled={saving} />
                <Button variant="secondary" size="sm" onClick={() => change('arguments', draft.arguments.filter((_, position) => position !== index))} disabled={saving}>Remove argument {index + 1}</Button>
              </div>
            ))}
            <div className="prompt-automations__actions row">
              <Button variant="secondary" size="sm" onClick={() => change('arguments', [...draft.arguments, { name: '', type: 'word' }])} disabled={saving || draft.arguments.length >= 16 || draft.arguments.some(argument => argument.type === 'text')}>Add captured argument</Button>
            </div>
          </div>
          <div className="prompt-automations__section column">
            <TextField label="Program" value={draft.program} onChange={value => change('program', value)} disabled={saving} placeholder="make" />
            <p className="hint">Runs in the session working directory. Each row below is one program argument. Use {'{{service}}'} to insert a captured value. Values are passed literally. For shell commands, choose /bin/sh and pass -c and the script as separate arguments.</p>
            {draft.programArgs.map((argument, index) => (
              <div key={index} className="prompt-automations__fields row">
                <TextField label={`Program argument ${index + 1}`} value={argument} onChange={value => change('programArgs', draft.programArgs.map((item, position) => position === index ? value : item))} disabled={saving} placeholder={index === 0 ? 'deploy' : '{{service}}'} />
                <Button variant="secondary" size="sm" onClick={() => change('programArgs', draft.programArgs.filter((_, position) => position !== index))} disabled={saving}>Remove program argument {index + 1}</Button>
              </div>
            ))}
            <div className="prompt-automations__actions row">
              <Button variant="secondary" size="sm" onClick={() => change('programArgs', [...draft.programArgs, ''])} disabled={saving || draft.programArgs.length >= 64}>Add program argument</Button>
            </div>
            <TextField label="Timeout in seconds (up to 300)" type="number" min="0.001" max="300" step="0.001" value={draft.timeoutMs / 1000} onChange={value => change('timeoutMs', Number(value) * 1000)} disabled={saving} />
          </div>
          <div className="prompt-automations__section column">
            <strong>Prompt syntax</strong>
            <code className="prompt-automations__syntax">{example}</code>
            <p className="hint">Harness removes the matched phrase and arguments before sending the prompt to an agent. Commands and their output stay in Harness.</p>
          </div>
          {error && <p className="registry__error" role="alert">{error}</p>}
          <div className="prompt-automations__actions row">
            <Button size="sm" onClick={save} disabled={saving || !draft.name.trim() || !draft.phrase.trim() || !draft.program.trim()}>{saving ? 'Saving…' : 'Save automation'}</Button>
            <Button variant="secondary" size="sm" onClick={onCancel} disabled={saving}>Cancel</Button>
          </div>
        </div>
      </CardSection>
    </Card>
  )
}

const Execution = ({ execution }) => {
  return (
    <details className="prompt-automations__execution">
      <summary>{execution.ruleName || execution.name || execution.ruleId} · {execution.status} · {execution.event}{execution.createdAt && ` · ${new Date(execution.createdAt).toLocaleString()}`}</summary>
      <div className="prompt-automations__section column">
        <span>Session: {execution.sessionId} · Run: {execution.runId || '—'}</span>
        {execution.exitCode != null && <span>Exit code: {execution.exitCode}</span>}
        {execution.error && <p className="registry__error">{execution.error}</p>}
        {execution.stdout && <pre className="prompt-automations__output">{execution.stdout}</pre>}
        {execution.stderr && <pre className="prompt-automations__output">{execution.stderr}</pre>}
        {execution.truncated && <p className="hint">Output was truncated at 32 KiB.</p>}
      </div>
    </details>
  )
}

const PromptAutomations = () => {
  const api = useWorkspaceApi()
  const { catalog, executions, error, loading, saved, removed, refresh } = usePromptAutomations()
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState(null)
  const [deleting, setDeleting] = useState(null)

  const mutate = async (operation) => {
    setBusy(true)
    setActionError(null)
    try {
      await operation()
      setDeleting(null)
    } catch (err) {
      setActionError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="prompt-automations column" aria-label="Automation">
      <div className="prompt-automations__heading row">
        <div>
          <h3>Automation</h3>
          <p className="hint">Say <code>automatically run deploy service foo</code> to capture a phrase and run a program at a chosen event. Rules apply across workspaces on this Harness machine. Start and end events refer to an agent turn.</p>
        </div>
        <div className="prompt-automations__actions row">
          <Button size="sm" onClick={() => { setDraft(blankRule()) }} disabled={!catalog || loading || busy || Boolean(draft)}>Add automation</Button>
          <Button variant="secondary" size="sm" onClick={refresh} disabled={loading || busy || Boolean(draft)}>{loading ? 'Loading…' : 'Refresh automations'}</Button>
        </div>
      </div>
      {error && <p className="registry__error" role="alert">{error}</p>}
      {actionError && <p className="registry__error" role="alert">{actionError}</p>}
      {draft && <AutomationEditor key={draft.id} initial={draft} events={catalog.events} argumentTypes={catalog.argumentTypes} onSaved={rule => {
        saved(rule)
        setDraft(null)
      }} onCancel={() => setDraft(null)} />}
      {catalog?.rules.length === 0 && !draft && <p className="hint">No automations configured. Add a phrase, its arguments, a program, and an event.</p>}
      {catalog?.rules.map(rule => (
        <Card key={rule.id}>
          <CardHeader><strong>{rule.name}</strong> <Badge size="small">{rule.enabled ? 'Enabled' : 'Disabled'}</Badge></CardHeader>
          <CardSection>
            <div className="prompt-automations__section column">
              <code className="prompt-automations__syntax">automatically run {rule.phrase}{rule.arguments.map(argument => ` <${argument.name}:${argument.type}>`).join('')}</code>
              <span>{catalog.events.find(event => event.id === rule.event)?.label || rule.event}</span>
              <code className="prompt-automations__syntax">{[rule.program, ...rule.programArgs].map(value => JSON.stringify(value)).join(' ')}</code>
              <div className="prompt-automations__actions row">
                <Button variant="secondary" size="sm" disabled={busy || loading || Boolean(draft)} onClick={() => {
                  setDraft(rule)
                  setDeleting(null)
                }}>Edit</Button>
                <Button variant="secondary" size="sm" disabled={busy || loading || Boolean(draft)} onClick={() => mutate(async () => {
                  const result = await api.savePromptAutomation({ ...rule, enabled: !rule.enabled })
                  saved(result.rule)
                })}>{rule.enabled ? 'Disable' : 'Enable'}</Button>
                <Button variant="secondary" size="sm" disabled={busy || loading || Boolean(draft)} onClick={() => setDeleting(rule.id)}>Delete</Button>
              </div>
              {deleting === rule.id && <div className="prompt-automations__actions row">
                <span>Delete {rule.name}?</span>
                <Button size="sm" disabled={busy} onClick={() => mutate(async () => {
                  await api.deletePromptAutomation(rule.id)
                  removed(rule.id)
                })}>Delete automation</Button>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => setDeleting(null)}>Cancel</Button>
              </div>}
            </div>
          </CardSection>
        </Card>
      ))}
      <details className="prompt-automations__history">
        <summary>Recent executions ({executions.length})</summary>
        <p className="hint">Refresh automations to update results.</p>
        {!executions.length && <p className="hint">No executions recorded.</p>}
        {executions.map(execution => <Execution key={execution.id} execution={execution} />)}
      </details>
    </section>
  )
}

export default PromptAutomations
