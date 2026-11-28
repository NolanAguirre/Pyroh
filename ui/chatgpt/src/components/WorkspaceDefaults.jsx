import { useEffect, useRef, useState } from 'react'
import { Button, Card, CardHeader, CardSection, SelectDisplay } from 'component-library'
import createChatApi from '../common/chatApi.js'
import { REASONING_EFFORTS, settingsPath } from '../common/chatDefaults.js'

const api = createChatApi()

const WorkspaceDefaults = ({ accountId, workspaceId, workspaceName, models, globalSettings, globalReady, globalReload, onSaved }) => {
  const [defaultModel, setDefaultModel] = useState('')
  const [defaultReasoningEffort, setDefaultReasoningEffort] = useState('')
  const [loading, setLoading] = useState(true)
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const requests = useRef(null)

  useEffect(() => {
    if (!accountId || !workspaceId) return
    const controller = new AbortController()
    requests.current = controller
    const load = async () => {
      setLoading(true)
      setReady(false)
      setSaving(false)
      setSaved(false)
      setError('')
      try {
        const result = await api.get(settingsPath(accountId, workspaceId), { signal: controller.signal })
        if (controller.signal.aborted) return
        if (result.account_id !== accountId || result.workspace_id !== workspaceId) throw new Error('The selected account or workspace changed. Reload settings.')
        setDefaultModel(result.workspace_settings.default_model || '')
        setDefaultReasoningEffort(result.workspace_settings.default_reasoning_effort || '')
        setReady(true)
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.message)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    load()
    return () => controller.abort()
  }, [accountId, workspaceId, reload, globalReload])

  const save = async event => {
    event.preventDefault()
    if (!globalReady || !ready || loading || saving) return
    const signal = requests.current.signal
    setSaving(true)
    setSaved(false)
    setError('')
    try {
      const result = await api.post('/settings/workspace', {
        account_id: accountId,
        workspace_id: workspaceId,
        default_model: defaultModel || null,
        default_reasoning_effort: defaultReasoningEffort || null,
      }, { signal })
      if (signal.aborted) return
      if (result.account_id !== accountId || result.workspace_id !== workspaceId) throw new Error('The selected account or workspace changed. Reload settings.')
      setDefaultModel(result.workspace_settings.default_model || '')
      setDefaultReasoningEffort(result.workspace_settings.default_reasoning_effort || '')
      setSaved(true)
      onSaved()
    } catch (failure) {
      if (!signal.aborted) setError(failure.message)
    } finally {
      if (!signal.aborted) setSaving(false)
    }
  }

  const globalModel = models.find(item => item.id === globalSettings?.default_model)?.name || models[0]?.name || 'First available model'
  const globalEffort = REASONING_EFFORTS.find(item => item.id === globalSettings?.default_reasoning_effort)?.name || 'Medium'
  const disabled = !globalReady || !ready || loading || saving
  const unavailableModel = defaultModel && !models.some(item => item.id === defaultModel)

  return (
    <Card>
      <CardHeader>Workspace defaults</CardHeader>
      <CardSection>
        {!workspaceId ? <p className="chatgpt-settings__hint">Default (no workspace) uses global defaults. Choose a workspace in the header to set overrides.</p> : (
          <form className="chatgpt-settings__form column" onSubmit={save}>
            <p className="chatgpt-settings__hint">Applies to new chats in {workspaceName || 'the selected workspace'}. Each setting can inherit its saved global default.</p>
            <label className="chatgpt-settings__field column">
              <span>Default model</span>
              <SelectDisplay selected={defaultModel} select={value => {
                setDefaultModel(value || '')
                setSaved(false)
              }} options={[
                { value: '', displayValue: `Inherit global (${globalModel})` },
                ...(unavailableModel ? [{ value: defaultModel, displayValue: `${defaultModel} (unavailable)` }] : []),
                ...models.map(item => ({ value: item.id, displayValue: item.name })),
              ]} disabled={disabled} />
            </label>
            <label className="chatgpt-settings__field column">
              <span>Default reasoning effort</span>
              <SelectDisplay selected={defaultReasoningEffort} select={value => {
                setDefaultReasoningEffort(value || '')
                setSaved(false)
              }} options={[
                { value: '', displayValue: `Inherit global (${globalEffort})` },
                ...REASONING_EFFORTS.map(item => ({ value: item.id, displayValue: item.name })),
              ]} disabled={disabled} />
            </label>
            <div className="chatgpt-settings__actions row">
              <Button type="submit" variant="primary" size="sm" disabled={disabled} loading={saving}>Save workspace defaults</Button>
              <Button type="button" variant="ghost" size="sm" disabled={loading || saving} onClick={() => setReload(current => current + 1)}>Reload</Button>
            </div>
            <p className="chatgpt-settings__hint" role="status">{loading ? 'Loading workspace defaults…' : saving ? 'Saving…' : saved ? 'Saved. These defaults apply to new chats in this workspace.' : ''}</p>
            {error && <p className="chatgpt-settings__error" role="alert">{error}</p>}
          </form>
        )}
      </CardSection>
    </Card>
  )
}

export default WorkspaceDefaults
