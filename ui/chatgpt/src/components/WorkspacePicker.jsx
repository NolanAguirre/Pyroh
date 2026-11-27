import { useEffect, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import createChatApi from '../common/chatApi.js'

const api = createChatApi()

const WorkspacePicker = ({ devId, accountId, workspaceId, onSelect, disabled, onBusy }) => {
  const [workspaces, setWorkspaces] = useState([])
  const [name, setName] = useState('')
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const requests = useRef(null)

  useEffect(() => {
    const controller = new AbortController()
    requests.current = controller
    const load = async () => {
      setLoading(true)
      setError('')
      try {
        const result = await api.get(`/workspaces?account_id=${encodeURIComponent(accountId)}`, { signal: controller.signal })
        if (!controller.signal.aborted) setWorkspaces(result.workspaces)
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.message)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    load()
    return () => controller.abort()
  }, [accountId, reload])

  const create = async event => {
    event.preventDefault()
    const trimmed = name.trim()
    if (disabled || loading || creating || !trimmed) return
    if (trimmed.toLowerCase() === '_default') {
      setError('The name _default is reserved. Choose another name.')
      return
    }
    const signal = requests.current.signal
    setCreating(true)
    onBusy(true)
    setError('')
    try {
      const result = await api.post('/workspaces', { name: trimmed, account_id: accountId }, { signal })
      if (signal.aborted) return
      setWorkspaces(current => [...current, result.workspace])
      setName('')
      onSelect(result.workspace.id)
    } catch (failure) {
      if (!signal.aborted) setError(failure.message)
    } finally {
      if (!signal.aborted) {
        setCreating(false)
        onBusy(false)
      }
    }
  }

  return (
    <DevScope id={devId} state={{ workspaceId: workspaceId || '', loading, creating, disabled, error: Boolean(error) }}>
      <section className="workspace-picker column" aria-label="Workspace">
        <div className="workspace-picker__controls row">
          <DevScope id="yn8wqbw" state={{ workspaceId: workspaceId || '' }}>
            <label className="workspace-picker__field row">
              <span>Workspace</span>
              <select value={workspaceId || ''} onChange={event => onSelect(event.target.value || null)} disabled={disabled || loading || creating}>
                <option value="">Default (no workspace)</option>
                {workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
              </select>
            </label>
          </DevScope>
          <DevScope id="4hvzhna" state={{ creating }}>
            <form className="workspace-picker__create row" onSubmit={create}>
              <label className="workspace-picker__field row">
                <span>New workspace</span>
                <input className="workspace-picker__input" value={name} onChange={event => setName(event.target.value)} placeholder="Workspace name" disabled={disabled || loading || creating} required />
              </label>
              <Button type="submit" variant="secondary" size="sm" disabled={disabled || loading || creating || !name.trim()} loading={creating}>Create</Button>
            </form>
          </DevScope>
        </div>
        <p className="workspace-picker__hint">{loading ? 'Loading workspaces…' : disabled ? 'Finish the current chat action before switching workspaces.' : 'Chat and Files share this workspace. Switching opens a fresh chat view.'}</p>
        {error && (
          <DevScope id="obi80t7">
            <div className="workspace-picker__error row" role="alert">
              <span>{error}</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => setReload(current => current + 1)} disabled={disabled || loading || creating}>Reload workspaces</Button>
            </div>
          </DevScope>
        )}
      </section>
    </DevScope>
  )
}

export default WorkspacePicker
