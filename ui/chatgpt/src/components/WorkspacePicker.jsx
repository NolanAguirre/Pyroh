import { useEffect, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import createChatApi from '../common/chatApi.js'

const api = createChatApi()

const WorkspacePicker = ({ devId, accountId, workspaceId, onSelect, disabled }) => {
  const [workspaces, setWorkspaces] = useState([])
  const [loading, setLoading] = useState(true)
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

  return (
    <DevScope id={devId} state={{ workspaceId: workspaceId || '', loading, disabled, error: Boolean(error) }}>
      <section className="workspace-picker column" aria-label="Workspace">
        <div className="workspace-picker__controls row">
          <DevScope id="yn8wqbw" state={{ workspaceId: workspaceId || '' }}>
            <label className="workspace-picker__field row">
              <span>Workspace</span>
              <select value={workspaceId || ''} onChange={event => onSelect(event.target.value || null)} disabled={disabled || loading}>
                <option value="">Default (no workspace)</option>
                {workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
              </select>
            </label>
          </DevScope>
        </div>
        <p className="workspace-picker__hint">{loading ? 'Loading workspaces…' : disabled ? 'Finish the current chat action before switching workspaces.' : 'Chat and Files share this workspace. Switching opens a fresh chat view.'}</p>
        {error && (
          <DevScope id="obi80t7">
            <div className="workspace-picker__error row" role="alert">
              <span>{error}</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => setReload(current => current + 1)} disabled={disabled || loading}>Reload workspaces</Button>
            </div>
          </DevScope>
        )}
      </section>
    </DevScope>
  )
}

export default WorkspacePicker
