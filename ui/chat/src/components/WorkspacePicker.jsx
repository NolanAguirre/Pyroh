import { useEffect, useId, useRef, useState } from 'react'
import { Button, DevScope, DropdownTypeahead, DropdownTypeaheadMenu, DropdownTypeaheadTrigger } from 'component-library'
import createChatApi from '../common/chatApi.js'

const api = createChatApi()

const WorkspacePicker = ({ devId, accountId, workspaceId, onWorkspaceChange, disabled = false, inline = false }) => {
  const [workspaces, setWorkspaces] = useState([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [createError, setCreateError] = useState('')
  const [reload, setReload] = useState(0)
  const missingReload = useRef('')
  const requests = useRef(null)
  const selectWorkspace = useRef(onWorkspaceChange)
  const id = useId()
  const error = loadError || createError
  const unavailable = disabled || loading || creating || Boolean(loadError)
  const selected = workspaces.find(workspace => workspace.id === workspaceId)
  const name = loading
    ? 'Loading workspace…'
    : selected?.name || (workspaceId ? 'Selected workspace' : 'Default (no workspace)')

  useEffect(() => {
    selectWorkspace.current = onWorkspaceChange
  }, [onWorkspaceChange])

  useEffect(() => {
    const controller = new AbortController()
    requests.current = controller
    const load = async () => {
      setLoading(true)
      setLoadError('')
      setCreateError('')
      setCreating(false)
      try {
        const result = await api.get(`/workspaces?account_id=${encodeURIComponent(accountId)}`, { signal: controller.signal })
        if (!controller.signal.aborted) setWorkspaces(result.workspaces)
      } catch (failure) {
        if (!controller.signal.aborted) setLoadError(failure.message)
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

  const createWorkspace = async name => {
    if (unavailable) return
    const { signal } = requests.current
    setCreating(true)
    setCreateError('')
    try {
      const { workspace } = await api.post('/workspaces', { name, account_id: accountId }, { signal })
      if (signal.aborted) return
      setWorkspaces(current => [...current, workspace].sort((a, b) => a.name.localeCompare(b.name)))
      selectWorkspace.current(workspace.id)
    } catch (failure) {
      if (!signal.aborted) setCreateError(failure.message)
    } finally {
      if (!signal.aborted) setCreating(false)
    }
  }

  return (
    <DevScope id={devId} state={{ workspaceId: workspaceId || '', loading, error: Boolean(error) }}>
      <section className={`workspace-picker column${inline ? ' workspace-picker--inline' : ''}`} aria-label="Workspace">
        <div className="workspace-picker__controls row">
          {inline ? (
            <div className="workspace-picker__field column">
              <span className="workspace-picker__label" id={`${id}-label`}>Workspace</span>
              <p className="workspace-picker__name" aria-labelledby={`${id}-label`}>{name}</p>
            </div>
          ) : (
            <DevScope id="a1cz46v" state={{ workspaceId: workspaceId || '' }}>
              <div className="workspace-picker__field column">
                <label className="workspace-picker__label" htmlFor={`${id}-select`}>Workspace</label>
                <DropdownTypeahead
                  selected={workspaceId}
                  options={[
                    { value: null, displayValue: 'Default (no workspace)' },
                    ...workspaces.map(workspace => ({ value: workspace.id, displayValue: workspace.name })),
                  ]}
                  change={next => {
                    setCreateError('')
                    onWorkspaceChange(next)
                  }}
                  create={createWorkspace}
                  filterable
                >
                  <DropdownTypeaheadTrigger id={`${id}-select`} disabled={unavailable}>
                    {loading ? 'Loading workspace…' : creating ? 'Creating workspace…' : name}
                  </DropdownTypeaheadTrigger>
                  <DropdownTypeaheadMenu
                    filterPlaceholder="Find or create a workspace"
                    createLabel={value => `Create new workspace "${value}"`}
                  />
                </DropdownTypeahead>
              </div>
            </DevScope>
          )}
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
