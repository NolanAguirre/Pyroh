import { useEffect, useId, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import createChatApi from '../common/chatApi.js'

const api = createChatApi()

const WorkspacePicker = ({ devId, accountId, workspaceId, inline = false }) => {
  const [workspaces, setWorkspaces] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const missingReload = useRef('')
  const id = useId()
  const selected = workspaces.find(workspace => workspace.id === workspaceId)
  const name = loading
    ? 'Loading workspace…'
    : selected?.name || (workspaceId ? 'Selected workspace' : 'Default (no workspace)')

  useEffect(() => {
    const controller = new AbortController()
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

  useEffect(() => {
    if (loading || !workspaceId) return
    if (workspaces.some(workspace => workspace.id === workspaceId)) {
      missingReload.current = ''
      return
    }
    if (missingReload.current === workspaceId) return
    missingReload.current = workspaceId
    setReload(current => current + 1)
  }, [workspaceId, workspaces, loading])

  return (
    <DevScope id={devId} state={{ workspaceId: workspaceId || '', loading, error: Boolean(error) }}>
      <section className={`workspace-picker column${inline ? ' workspace-picker--inline' : ''}`} aria-label="Workspace">
        <div className="workspace-picker__controls row">
          <DevScope id="yn8wqbw" state={{ workspaceId: workspaceId || '' }}>
            <div className="workspace-picker__field column">
              <span className="workspace-picker__label" id={`${id}-label`}>Workspace</span>
              <p className="workspace-picker__name" aria-labelledby={`${id}-label`}>{name}</p>
            </div>
          </DevScope>
        </div>
        {!inline && !loading && <p className="workspace-picker__hint">Chat and Files share this workspace.</p>}
        {error && (
          <DevScope id="obi80t7">
            <div className="workspace-picker__error row" role="alert">
              <span>{error}</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => setReload(current => current + 1)} disabled={loading}>Reload workspaces</Button>
            </div>
          </DevScope>
        )}
      </section>
    </DevScope>
  )
}

export default WorkspacePicker
