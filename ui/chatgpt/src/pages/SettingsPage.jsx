import { useEffect, useRef, useState } from 'react'
import { Button, Card, CardHeader, CardSection, SelectDisplay } from 'component-library'
import createChatApi from '../common/chatApi.js'

const api = createChatApi()

const SettingsPage = ({ accountId }) => {
  const [workspaceId, setWorkspaceId] = useState(null)
  const [workspaces, setWorkspaces] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [ready, setReady] = useState(false)
  const [reload, setReload] = useState(0)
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
        const [preferences, available] = await Promise.all([
          api.get(`/settings?account_id=${encodeURIComponent(accountId)}`, { signal: controller.signal }),
          api.get(`/workspaces?account_id=${encodeURIComponent(accountId)}`, { signal: controller.signal }),
        ])
        if (controller.signal.aborted) return
        if (preferences.account_id !== accountId) throw new Error('The selected account changed. Reload settings.')
        setWorkspaces(available.workspaces)
        setWorkspaceId(available.workspaces.some(workspace => workspace.id === preferences.settings.default_workspace_id) ? preferences.settings.default_workspace_id : null)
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

  const save = async event => {
    event.preventDefault()
    if (!ready || loading || saving) return
    const signal = requests.current.signal
    setSaving(true)
    setError('')
    setSaved(false)
    try {
      const result = await api.post('/settings', { account_id: accountId, default_workspace_id: workspaceId }, { signal })
      if (signal.aborted) return
      if (result.account_id !== accountId) throw new Error('The selected account changed. Reload settings.')
      setWorkspaceId(result.settings.default_workspace_id)
      setSaved(true)
    } catch (failure) {
      if (!signal.aborted) setError(failure.message)
    } finally {
      if (!signal.aborted) setSaving(false)
    }
  }

  return (
    <section className="chatgpt-settings column" aria-label="Settings">
      <header className="chatgpt-settings__header column">
        <h2>Settings</h2>
        <p className="chatgpt-settings__hint">Preferences for the selected ChatGPT account.</p>
      </header>
      {!accountId ? <p>Choose an account in Chat to manage settings.</p> : (
        <Card>
          <CardHeader>Workspace</CardHeader>
          <CardSection>
            <form className="chatgpt-settings__form column" onSubmit={save}>
              <label className="chatgpt-settings__field column">
                <span>Default workspace</span>
                <SelectDisplay selected={workspaceId || ''} select={value => {
                  setWorkspaceId(value || null)
                  setSaved(false)
                }} options={[{ value: '', displayValue: 'Default (no workspace)' }, ...workspaces.map(workspace => ({ value: workspace.id, displayValue: workspace.name }))]} disabled={!ready || loading || saving} />
              </label>
              <p className="chatgpt-settings__hint">Used when the page loads or you switch accounts. Saving does not change your current workspace. The header picker changes only this session.</p>
              <div className="chatgpt-settings__actions row">
                <Button type="submit" variant="primary" size="sm" disabled={!ready || loading || saving} loading={saving}>Save default workspace</Button>
                <Button type="button" variant="ghost" size="sm" disabled={loading || saving} onClick={() => setReload(current => current + 1)}>Reload</Button>
              </div>
              <p className="chatgpt-settings__hint" role="status">{loading ? 'Loading settings…' : saving ? 'Saving…' : saved ? 'Saved. This choice applies on page load or account switch.' : ''}</p>
              {error && <p className="chatgpt-settings__error" role="alert">{error}</p>}
            </form>
          </CardSection>
        </Card>
      )}
    </section>
  )
}

export default SettingsPage
