import { useEffect, useRef, useState } from 'react'
import { Button, Card, CardHeader, CardSection, DevScope, SelectDisplay } from 'component-library'
import createChatApi from '../common/chatApi.js'
import TextSize from '../components/TextSize.jsx'
import SpeechSpeed from '../components/SpeechSpeed.jsx'
import AudioAutoSend from '../components/AudioAutoSend.jsx'
import WorkspaceDefaults from '../components/WorkspaceDefaults.jsx'
import ClaudeConnection from '../components/ClaudeConnection.jsx'
import { API_KEY_PROVIDERS, REASONING_EFFORTS, effortForModelChange, getReasoningSelection, modelOptions } from '../common/chatDefaults.js'
import { embedded } from '../common/embeddedChat.js'

const api = createChatApi()

const SettingsPage = ({ accountId, workspaceId: selectedWorkspaceId, onDefaultsSaved, auth, onRefreshConnection, modelCatalog }) => {
  const [workspaceId, setWorkspaceId] = useState(null)
  const [workspaces, setWorkspaces] = useState([])
  const [models, setModels] = useState([])
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')
  const [globalSettings, setGlobalSettings] = useState(null)
  const [defaultModel, setDefaultModel] = useState('')
  const [defaultReasoningEffort, setDefaultReasoningEffort] = useState('medium')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [ready, setReady] = useState(false)
  const [reload, setReload] = useState(0)
  const [fontSize, setFontSize] = useState(15)
  const fontTouched = useRef(false)
  const requests = useRef(null)
  const catalogVersion = useRef(0)
  const latestCatalog = useRef(modelCatalog)

  useEffect(() => {
    if (!accountId) return
    const controller = new AbortController()
    requests.current = controller
    const version = catalogVersion.current
    const load = async () => {
      setLoading(true)
      setSaving(false)
      setReady(false)
      setError('')
      setCreateError('')
      setCreating(false)
      setSaved(false)
      try {
        const [preferences, available, catalog] = await Promise.all([
          api.get(`/settings?account_id=${encodeURIComponent(accountId)}`, { signal: controller.signal }),
          api.get(`/workspaces?account_id=${encodeURIComponent(accountId)}`, { signal: controller.signal }),
          api.get('/models', { signal: controller.signal }),
        ])
        if (controller.signal.aborted) return
        if (preferences.account_id !== accountId) throw new Error('The selected account changed. Reload settings.')
        setGlobalSettings(preferences.settings)
        setWorkspaces(available.workspaces)
        setWorkspaceId(available.workspaces.some(workspace => workspace.id === preferences.settings.default_workspace_id) ? preferences.settings.default_workspace_id : null)
        if (version === catalogVersion.current) setModels(catalog.models)
        const preferredModel = preferences.settings.default_model
        setDefaultModel(preferredModel || '')
        const preferredEffort = preferences.settings.default_reasoning_effort
        setDefaultReasoningEffort(effortForModelChange(catalog.models, preferredModel || catalog.models[0]?.id, preferredEffort ?? 'medium'))
        setReady(true)
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.message)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    load()
    return () => controller.abort()
  }, [accountId, reload])

  useEffect(() => {
    if (!Array.isArray(modelCatalog)) return
    if (latestCatalog.current !== modelCatalog) catalogVersion.current += 1
    latestCatalog.current = modelCatalog
    setModels(modelCatalog)
  }, [modelCatalog])

  const refreshConnection = async () => {
    const controller = requests.current
    setRefreshError('')
    const catalog = await onRefreshConnection()
    if (controller !== requests.current || controller?.signal.aborted) return
    if (Array.isArray(catalog)) {
      catalogVersion.current += 1
      setModels(catalog)
    }
  }

  const refreshModels = async () => {
    setRefreshing(true)
    try {
      await refreshConnection()
    } catch (failure) {
      setRefreshError(failure.message || 'Could not refresh models.')
    } finally {
      setRefreshing(false)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    api.getUiSettings({ signal: controller.signal })
      .then(settings => {
        if (controller.signal.aborted || fontTouched.current) return
        const size = settings?.chatgptTranscriptFontSize
        if (Number.isInteger(size) && size >= 12 && size <= 24) setFontSize(size)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [])

  const changeFontSize = value => {
    const next = Number(value)
    if (!Number.isInteger(next) || next < 12 || next > 24) return
    fontTouched.current = true
    setFontSize(next)
    api.saveChatgptTranscriptFontSize(next).catch(() => {})
  }

  const createWorkspace = async event => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!ready || loading || creating || !trimmed) return
    if (trimmed.toLowerCase() === '_default') {
      setCreateError('The name _default is reserved. Choose another name.')
      return
    }
    const signal = requests.current.signal
    setCreating(true)
    setCreateError('')
    try {
      const result = await api.post('/workspaces', { name: trimmed, account_id: accountId }, { signal })
      if (signal.aborted) return
      setWorkspaces(current => [...current, result.workspace])
      setName('')
    } catch (failure) {
      if (!signal.aborted) setCreateError(failure.message)
    } finally {
      if (!signal.aborted) setCreating(false)
    }
  }

  const save = async event => {
    event.preventDefault()
    if (!ready || loading || saving || !modelAvailable || !effortAvailable) return
    const signal = requests.current.signal
    setSaving(true)
    setError('')
    setSaved(false)
    try {
      const result = await api.post('/settings', {
        account_id: accountId,
        default_workspace_id: workspaceId,
        default_model: defaultModel || null,
        default_reasoning_effort: defaultReasoningEffort,
      }, { signal })
      if (signal.aborted) return
      if (result.account_id !== accountId) throw new Error('The selected account changed. Reload settings.')
      setGlobalSettings(result.settings)
      setWorkspaceId(result.settings.default_workspace_id)
      setDefaultModel(result.settings.default_model || '')
      setDefaultReasoningEffort(result.settings.default_reasoning_effort ?? 'medium')
      setSaved(true)
      onDefaultsSaved()
    } catch (failure) {
      if (!signal.aborted) setError(failure.message)
    } finally {
      if (!signal.aborted) setSaving(false)
    }
  }

  const effectiveModel = defaultModel || models[0]?.id || ''
  const selectedModel = models.find(item => item.id === effectiveModel)
  const modelAvailable = Boolean(selectedModel)
  const { reasoningEfforts, effortAvailable } = getReasoningSelection(selectedModel, effectiveModel, defaultReasoningEffort)
  const effortLabel = REASONING_EFFORTS.find(item => item.id === defaultReasoningEffort)?.name || defaultReasoningEffort || 'Choose an effort'

  return (
    <DevScope id="ihbq51d" state={{ accountId: accountId || '', loading, saving, saved, ready }}>
      <section className="chatgpt-settings column" aria-label="Settings">
        <header className="chatgpt-settings__header column">
          <h2>Settings</h2>
          <p className="chatgpt-settings__hint">{embedded ? 'Chat preferences and workspace defaults.' : 'Chat and account preferences.'}</p>
        </header>
        <DevScope id="b7k3nqp" state={{ fontSize }}>
          <Card>
            <CardHeader>Chat</CardHeader>
            <CardSection>
              <div className="chatgpt-settings__text-size column">
                <TextSize value={fontSize} onChange={changeFontSize} showValue />
                <p className="chatgpt-settings__hint">Sets how big the text is in the chat window. It applies right away.</p>
              </div>
            </CardSection>
            <CardSection>
              <div className="chatgpt-settings__speech column">
                <SpeechSpeed />
              </div>
            </CardSection>
            <CardSection>
              <AudioAutoSend />
            </CardSection>
          </Card>
        </DevScope>
        {!accountId ? <DevScope id="j2ygkzl"><p>Choose an account in Chat to manage settings.</p></DevScope> : (
          <>
          {embedded ? error && <p className="chatgpt-settings__error" role="alert">{error}</p> : <>
          <div id="claude-connection">
            <ClaudeConnection accountId={accountId} connection={auth?.connections?.claude} canManage={Boolean(auth?.account?.id === accountId)} onRefresh={refreshConnection} />
          </div>
          {Object.entries(API_KEY_PROVIDERS).map(([provider, { name, key, service }]) => {
            const available = models.some(item => item.provider === provider)
            return (
              <Card key={provider}>
                <CardHeader>{name}</CardHeader>
                <CardSection>
                  <div className="chatgpt-settings__actions row" id={provider}>
                    <p className="chatgpt-settings__hint" role="status">
                      {loading || refreshing ? 'Loading models…' : available ? 'Available without a ChatGPT plan.' : `No ${name} models available.`}
                      {' '}Set <code>{key}</code> on the {service} service, then refresh models.
                    </p>
                    <Button type="button" variant="secondary" size="sm" disabled={loading || refreshing} loading={refreshing} onClick={refreshModels}>Refresh models</Button>
                  </div>
                </CardSection>
              </Card>
            )
          })}
          {refreshError && <p className="chatgpt-settings__error" role="alert">{refreshError}</p>}
          <DevScope id="4hvzhna" state={{ creating, ready }}>
            <Card>
              <CardHeader>Workspaces</CardHeader>
              <CardSection>
                <form className="chatgpt-settings__form column" onSubmit={createWorkspace}>
                  <label className="chatgpt-settings__field column">
                    <span>New workspace</span>
                    <input className="chatgpt-settings__input" value={name} onChange={event => setName(event.target.value)} placeholder="Workspace name" disabled={!ready || loading || creating} required />
                  </label>
                  <p className="chatgpt-settings__hint">Adds the workspace to the default list. It does not change the workspace you are using now.</p>
                  <div className="chatgpt-settings__actions row">
                    <Button type="submit" variant="secondary" size="sm" disabled={!ready || loading || creating || !name.trim()} loading={creating}>Create</Button>
                  </div>
                  {createError && <p className="chatgpt-settings__error" role="alert">{createError}</p>}
                </form>
              </CardSection>
            </Card>
          </DevScope>
          <DevScope id="r8p4ht6" state={{ workspaceId: workspaceId || '', defaultModel, defaultReasoningEffort }}>
            <Card>
              <CardHeader>Global defaults</CardHeader>
              <CardSection>
                <DevScope id="zor5g48" state={{ ready, saving }}>
                  <form className="chatgpt-settings__form column" onSubmit={save}>
                    <DevScope id="f9b4xzq" state={{ workspaceId: workspaceId || '' }}>
                      <label className="chatgpt-settings__field column">
                        <span>Default workspace</span>
                        <SelectDisplay selected={workspaceId || ''} select={value => {
                          setWorkspaceId(value || null)
                          setSaved(false)
                        }} options={[{ value: '', displayValue: 'Default (no workspace)' }, ...workspaces.map(workspace => ({ value: workspace.id, displayValue: workspace.name }))]} disabled={!ready || loading || saving} />
                      </label>
                    </DevScope>
                    <p className="chatgpt-settings__hint">Used when the page loads or you switch accounts. Saving does not change your current workspace. The header picker changes only this session.</p>
                    <DevScope id="m4k2d9p" state={{ defaultModel }}>
                      <label className="chatgpt-settings__field column">
                        <span>Default model</span>
                        <SelectDisplay selected={defaultModel} select={value => {
                          setDefaultModel(value || '')
                          setDefaultReasoningEffort(effortForModelChange(models, value || models[0]?.id, defaultReasoningEffort))
                          setSaved(false)
                        }} options={[{ value: '', displayValue: models.length ? 'First available model' : 'No models available' }, ...modelOptions(models, defaultModel)]} disabled={!ready || loading || saving} />
                      </label>
                    </DevScope>
                    {ready && !modelAvailable && <p className="chatgpt-settings__error" role="alert">{effectiveModel ? `Model "${effectiveModel}" is unavailable.` : 'No models are available.'} Choose another model or check <a href="#openrouter">OpenRouter</a>, <a href="#venice">Venice</a>, <a href="#hexapi">HEX</a>, <a href="#claude-connection">Claude Code</a> or your ChatGPT plan.</p>}
                    {reasoningEfforts.length > 0 && <DevScope id="n7p3w1q" state={{ defaultReasoningEffort }}>
                      <label className="chatgpt-settings__field column">
                        <span>Default reasoning effort</span>
                        <SelectDisplay selected={defaultReasoningEffort} select={value => {
                          setDefaultReasoningEffort(value || '')
                          setSaved(false)
                        }} options={[
                          ...(!effortAvailable ? [{ value: defaultReasoningEffort, displayValue: `${effortLabel} (unsupported)` }] : []),
                          ...reasoningEfforts.map(item => ({ value: item.id, displayValue: item.name })),
                        ]} disabled={!ready || loading || saving} />
                      </label>
                    </DevScope>}
                    {ready && !effortAvailable && <p className="chatgpt-settings__error" role="alert">The selected reasoning effort is unsupported for the effective model. Choose an available model and a supported effort before saving.</p>}
                    <p className="chatgpt-settings__hint">Model and reasoning effort apply only to newly created chats. Existing conversations keep their stored values.</p>
                    <DevScope id="fl8zf4s" state={{ ready, loading, saving }}>
                      <div className="chatgpt-settings__actions row">
                        <Button devId="zkt4yfc" type="submit" variant="primary" size="sm" disabled={!ready || loading || saving || !modelAvailable || !effortAvailable} loading={saving}>Save global defaults</Button>
                        <Button devId="3y4uu5o" type="button" variant="ghost" size="sm" disabled={loading || saving} onClick={() => setReload(current => current + 1)}>Reload</Button>
                      </div>
                    </DevScope>
                    <DevScope id="vgvo3tm" state={{ loading, saving, saved }}>
                      <p className="chatgpt-settings__hint" role="status">{loading ? 'Loading settings…' : saving ? 'Saving…' : saved ? 'Saved. Workspace applies on page load or account switch. Model and effort apply to new chats.' : ''}</p>
                    </DevScope>
                    {error && <DevScope id="q5vejq5"><p className="chatgpt-settings__error" role="alert">{error}</p></DevScope>}
                  </form>
                </DevScope>
              </CardSection>
            </Card>
          </DevScope>
          </>}
          <WorkspaceDefaults
            key={`${accountId}:${selectedWorkspaceId || '_default'}`}
            accountId={accountId}
            workspaceId={selectedWorkspaceId}
            workspaceName={workspaces.find(workspace => workspace.id === selectedWorkspaceId)?.name}
            models={models}
            globalSettings={globalSettings}
            globalReady={ready && !loading && !saving}
            globalReload={reload}
            onSaved={onDefaultsSaved}
          />
          </>
        )}
      </section>
    </DevScope>
  )
}

export default SettingsPage
