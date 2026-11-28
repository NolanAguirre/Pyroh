import { useEffect, useRef, useState } from 'react'
import { Button, Card, CardHeader, CardSection, DevScope, SelectDisplay } from 'component-library'
import createChatApi from '../common/chatApi.js'
import TextSize from '../components/TextSize.jsx'
import AudioAutoSend from '../components/AudioAutoSend.jsx'

const api = createChatApi()

const REASONING_EFFORTS = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'XHigh' },
]

const SettingsPage = ({ accountId }) => {
  const [workspaceId, setWorkspaceId] = useState(null)
  const [workspaces, setWorkspaces] = useState([])
  const [models, setModels] = useState([])
  const [defaultModel, setDefaultModel] = useState('')
  const [defaultReasoningEffort, setDefaultReasoningEffort] = useState('medium')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [ready, setReady] = useState(false)
  const [reload, setReload] = useState(0)
  const [fontSize, setFontSize] = useState(15)
  const fontTouched = useRef(false)
  const requests = useRef(null)

  useEffect(() => {
    if (!accountId) return
    const controller = new AbortController()
    requests.current = controller
    const load = async () => {
      setLoading(true)
      setReady(false)
      setError('')
      setSaved(false)
      try {
        const [preferences, available, catalog] = await Promise.all([
          api.get(`/settings?account_id=${encodeURIComponent(accountId)}`, { signal: controller.signal }),
          api.get(`/workspaces?account_id=${encodeURIComponent(accountId)}`, { signal: controller.signal }),
          api.get('/models', { signal: controller.signal }),
        ])
        if (controller.signal.aborted) return
        if (preferences.account_id !== accountId) throw new Error('The selected account changed. Reload settings.')
        setWorkspaces(available.workspaces)
        setWorkspaceId(available.workspaces.some(workspace => workspace.id === preferences.settings.default_workspace_id) ? preferences.settings.default_workspace_id : null)
        setModels(catalog.models)
        const preferredModel = preferences.settings.default_model
        setDefaultModel(catalog.models.some(item => item.id === preferredModel) ? preferredModel : '')
        const preferredEffort = preferences.settings.default_reasoning_effort
        setDefaultReasoningEffort(REASONING_EFFORTS.some(item => item.id === preferredEffort) ? preferredEffort : 'medium')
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

  const save = async event => {
    event.preventDefault()
    if (!ready || loading || saving) return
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
      setWorkspaceId(result.settings.default_workspace_id)
      setDefaultModel(models.some(item => item.id === result.settings.default_model) ? result.settings.default_model : '')
      setDefaultReasoningEffort(REASONING_EFFORTS.some(item => item.id === result.settings.default_reasoning_effort) ? result.settings.default_reasoning_effort : 'medium')
      setSaved(true)
    } catch (failure) {
      if (!signal.aborted) setError(failure.message)
    } finally {
      if (!signal.aborted) setSaving(false)
    }
  }

  return (
    <DevScope id="ihbq51d" state={{ accountId: accountId || '', loading, saving, saved, ready }}>
      <section className="chatgpt-settings column" aria-label="Settings">
        <header className="chatgpt-settings__header column">
          <h2>Settings</h2>
          <p className="chatgpt-settings__hint">Chat and account preferences.</p>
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
              <AudioAutoSend />
            </CardSection>
          </Card>
        </DevScope>
        {!accountId ? <DevScope id="j2ygkzl"><p>Choose an account in Chat to manage settings.</p></DevScope> : (
          <DevScope id="r8p4ht6" state={{ workspaceId: workspaceId || '', defaultModel, defaultReasoningEffort }}>
            <Card>
              <CardHeader>Defaults</CardHeader>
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
                          setSaved(false)
                        }} options={[{ value: '', displayValue: models.length ? 'First available model' : 'No models available' }, ...models.map(item => ({ value: item.id, displayValue: item.name }))]} disabled={!ready || loading || saving || !models.length} />
                      </label>
                    </DevScope>
                    <DevScope id="n7p3w1q" state={{ defaultReasoningEffort }}>
                      <label className="chatgpt-settings__field column">
                        <span>Default reasoning effort</span>
                        <SelectDisplay selected={defaultReasoningEffort} select={value => {
                          setDefaultReasoningEffort(value || 'medium')
                          setSaved(false)
                        }} options={REASONING_EFFORTS.map(item => ({ value: item.id, displayValue: item.name }))} disabled={!ready || loading || saving} />
                      </label>
                    </DevScope>
                    <p className="chatgpt-settings__hint">Model and reasoning effort apply only to newly created chats. Existing conversations keep their stored values.</p>
                    <DevScope id="fl8zf4s" state={{ ready, loading, saving }}>
                      <div className="chatgpt-settings__actions row">
                        <Button devId="zkt4yfc" type="submit" variant="primary" size="sm" disabled={!ready || loading || saving} loading={saving}>Save defaults</Button>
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
        )}
      </section>
    </DevScope>
  )
}

export default SettingsPage
