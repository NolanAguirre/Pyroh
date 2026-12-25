import { useEffect, useRef, useState } from 'react'
import { Button, Card, CardHeader, CardSection, SelectDisplay } from 'component-library'
import createChatApi from '../common/chatApi.js'
import { REASONING_EFFORTS, effortForModelChange, getReasoningSelection, modelOptions, settingsPath } from '../common/chatDefaults.js'
import { embedded } from '../common/embeddedChat.js'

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
        setDefaultReasoningEffort(effortForModelChange(
          models,
          result.effective_settings.default_model || models[0]?.id,
          result.workspace_settings.default_reasoning_effort || '',
          result.settings.default_reasoning_effort
        ))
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
    if (!globalReady || !ready || loading || saving || !modelAvailable || !effortAvailable) return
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

  const globalModelId = globalSettings?.default_model || models[0]?.id || ''
  const globalModel = models.find(item => item.id === globalModelId)?.name || (globalModelId ? `${globalModelId} (unavailable)` : 'No models available')
  const globalEffortId = globalSettings?.default_reasoning_effort ?? 'medium'
  const globalEffort = REASONING_EFFORTS.find(item => item.id === globalEffortId)?.name || globalEffortId
  const effectiveModel = defaultModel || globalModelId
  const effectiveEffort = defaultReasoningEffort || globalEffortId
  const selectedModel = models.find(item => item.id === effectiveModel)
  const modelAvailable = Boolean(selectedModel)
  const { reasoningEfforts, effortAvailable } = getReasoningSelection(selectedModel, effectiveModel, effectiveEffort)
  const globalEffortAvailable = reasoningEfforts.some(item => item.id === globalEffortId)
  const effortLabel = REASONING_EFFORTS.find(item => item.id === defaultReasoningEffort)?.name || defaultReasoningEffort
  const disabled = !globalReady || !ready || loading || saving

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
                setDefaultReasoningEffort(effortForModelChange(models, value || globalModelId, defaultReasoningEffort, globalEffortId))
                setSaved(false)
              }} options={[
                { value: '', displayValue: `Inherit global (${globalModel})` },
                ...modelOptions(models, defaultModel),
              ]} disabled={disabled} />
            </label>
            {ready && globalReady && !modelAvailable && <p className="chatgpt-settings__error" role="alert">{effectiveModel ? `Model "${effectiveModel}" is unavailable.` : 'No models are available.'} Choose another model or check {embedded ? 'model connections in Chat' : <><a href="#openrouter">OpenRouter</a>, <a href="#venice">Venice</a>, <a href="#hexapi">HEX</a>, <a href="#claude-connection">Claude Code</a> or your ChatGPT plan</>}.</p>}
            {reasoningEfforts.length > 0 && <label className="chatgpt-settings__field column">
              <span>Default reasoning effort</span>
              <SelectDisplay selected={defaultReasoningEffort} select={value => {
                setDefaultReasoningEffort(value || '')
                setSaved(false)
              }} options={[
                { value: '', displayValue: `Inherit global (${globalEffort})${globalEffortAvailable ? '' : ' (unsupported)'}` },
                ...(defaultReasoningEffort && !effortAvailable ? [{ value: defaultReasoningEffort, displayValue: `${effortLabel} (unsupported)` }] : []),
                ...reasoningEfforts.map(item => ({ value: item.id, displayValue: item.name })),
              ]} disabled={disabled} />
            </label>}
            {ready && globalReady && !effortAvailable && <p className="chatgpt-settings__error" role="alert">The {defaultReasoningEffort ? 'selected' : 'inherited global'} reasoning effort is unsupported for the effective model. Choose a supported effort override or change the model before saving.</p>}
            <div className="chatgpt-settings__actions row">
              <Button type="submit" variant="primary" size="sm" disabled={disabled || !modelAvailable || !effortAvailable} loading={saving}>Save workspace defaults</Button>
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
