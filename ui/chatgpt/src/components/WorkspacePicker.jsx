import { useEffect, useId, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import createChatApi from '../common/chatApi.js'

const api = createChatApi()

const WorkspacePicker = ({ devId, accountId, workspaceId, onSelect, disabled, inline = false }) => {
  const [workspaces, setWorkspaces] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(-1)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')
  const [pendingSelection, setPendingSelection] = useState(null)
  const requests = useRef(null)
  const submitting = useRef(false)
  const input = useRef(null)
  const nameInput = useRef(null)
  const addButton = useRef(null)
  const activeOption = useRef(null)
  const id = useId()
  const missingReload = useRef('')
  const unavailable = disabled || loading || creating
  const options = [{ id: '', name: 'Default (no workspace)' }, ...workspaces]
  const filtered = options.filter(workspace => workspace.name.toLowerCase().includes(query.trim().toLowerCase()))
  const selected = options.find(workspace => workspace.id === (workspaceId || ''))
  const expanded = open && !disabled && !loading
  const active = expanded && !adding && filtered[activeIndex]

  useEffect(() => {
    const controller = new AbortController()
    requests.current = controller
    submitting.current = false
    setOpen(false)
    setAdding(false)
    setCreating(false)
    setCreateError('')
    setPendingSelection(null)
    setWorkspaces([])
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
    if (disabled) setOpen(false)
  }, [disabled])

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

  useEffect(() => {
    if (expanded && adding && !creating) nameInput.current?.focus()
  }, [expanded, adding, creating])

  useEffect(() => {
    if (active) activeOption.current?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, query, expanded, adding])

  useEffect(() => {
    if (!pendingSelection || disabled || loading) return
    setPendingSelection(null)
    input.current?.focus()
    onSelect(pendingSelection)
  }, [pendingSelection, disabled, loading, onSelect])

  const close = () => {
    setOpen(false)
    setQuery('')
    setActiveIndex(-1)
  }

  const showOptions = () => {
    if (unavailable || adding) return
    setQuery('')
    setActiveIndex(Math.max(0, options.findIndex(workspace => workspace.id === (workspaceId || ''))))
    setOpen(true)
  }

  const select = value => {
    if (unavailable) return
    close()
    input.current?.focus()
    onSelect(value || null)
  }

  const startAdding = () => {
    if (unavailable) return
    setName(query.trim())
    setCreateError('')
    setAdding(true)
    setOpen(true)
    setActiveIndex(-1)
  }

  const cancelAdding = () => {
    if (creating) return
    setAdding(false)
    setCreateError('')
    close()
    input.current?.focus()
  }

  const handleKeyDown = event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || unavailable || adding) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!expanded) {
        showOptions()
        return
      }
      if (event.key === 'ArrowDown' && activeIndex >= filtered.length - 1) {
        setActiveIndex(-1)
        addButton.current?.focus()
        return
      }
      setActiveIndex(current => event.key === 'ArrowDown' ? current + 1 : Math.max(0, current - 1))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (!expanded) showOptions()
      else if (active) select(active.id)
      else if (!filtered.length) startAdding()
    }
  }

  const createWorkspace = async event => {
    event.preventDefault()
    const trimmed = name.trim()
    if (unavailable || submitting.current || !trimmed) return
    if (trimmed.toLowerCase() === '_default') {
      setCreateError('The name _default is reserved. Choose another name.')
      return
    }
    const signal = requests.current.signal
    submitting.current = true
    setCreating(true)
    setCreateError('')
    try {
      const result = await api.post('/workspaces', { name: trimmed, account_id: accountId }, { signal })
      if (signal.aborted) return
      setWorkspaces(current => [...current, result.workspace].sort((left, right) => left.name.localeCompare(right.name)))
      setAdding(false)
      setName('')
      close()
      setPendingSelection(result.workspace.id)
    } catch (failure) {
      if (!signal.aborted) setCreateError(failure.message)
    } finally {
      if (!signal.aborted) {
        submitting.current = false
        setCreating(false)
      }
    }
  }

  return (
    <DevScope id={devId} state={{ workspaceId: workspaceId || '', loading, disabled, error: Boolean(error), creating }}>
      <section className={`workspace-picker column${inline ? ' workspace-picker--inline' : ''}`} aria-label="Workspace" onBlur={event => {
        if (event.currentTarget.contains(event.relatedTarget) || creating) return
        close()
        setAdding(false)
      }} onKeyDown={event => {
        if (event.key !== 'Escape' || !expanded || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        if (creating) return
        cancelAdding()
      }}>
        <div className="workspace-picker__controls row">
          <DevScope id="yn8wqbw" state={{ workspaceId: workspaceId || '', open: expanded, adding }}>
            <div className="workspace-picker__field column">
              <label htmlFor={`${id}-input`}>Workspace</label>
              <div className="workspace-picker__dropdown column">
                <div className="workspace-picker__input-wrap">
                  <input
                    ref={input}
                    id={`${id}-input`}
                    className="workspace-picker__input"
                    role="combobox"
                    aria-autocomplete="list"
                    aria-expanded={expanded && !adding}
                    aria-controls={expanded && !adding ? `${id}-list` : undefined}
                    aria-activedescendant={active ? `${id}-option-${active.id || 'default'}` : undefined}
                    aria-describedby={inline ? undefined : `${id}-hint`}
                    autoComplete="off"
                    placeholder="Search workspaces…"
                    value={expanded && !adding ? query : selected?.name || (workspaceId ? 'Selected workspace' : 'Default (no workspace)')}
                    disabled={unavailable}
                    readOnly={adding}
                    onFocus={event => event.target.select()}
                    onClick={() => {
                      if (!expanded) showOptions()
                    }}
                    onChange={event => {
                      setQuery(event.target.value)
                      setActiveIndex(0)
                      setOpen(true)
                    }}
                    onKeyDown={handleKeyDown}
                  />
                  <span className="workspace-picker__chevron" aria-hidden="true">⌄</span>
                </div>
                {expanded && (
                  <div className="workspace-picker__menu column">
                    {adding ? (
                      <form className="workspace-picker__create column" onSubmit={createWorkspace} aria-busy={creating}>
                        <label htmlFor={`${id}-name`}>New workspace name</label>
                        <input ref={nameInput} id={`${id}-name`} className="workspace-picker__input" value={name} onChange={event => {
                          setName(event.target.value)
                          setCreateError('')
                        }} maxLength={80} required disabled={unavailable} aria-invalid={Boolean(createError)} aria-describedby={createError ? `${id}-create-error` : undefined} autoComplete="off" />
                        <div className="workspace-picker__actions row">
                          <Button type="submit" variant="primary" size="sm" disabled={unavailable || !name.trim()} loading={creating}>Create workspace</Button>
                          <Button type="button" variant="ghost" size="sm" disabled={creating} onClick={cancelAdding}>Cancel</Button>
                        </div>
                        {creating && <p className="workspace-picker__hint" role="status">Creating workspace…</p>}
                        {createError && <p id={`${id}-create-error`} className="workspace-picker__error" role="alert">{createError}</p>}
                      </form>
                    ) : (
                      <>
                        <ul id={`${id}-list`} className="workspace-picker__options" role="listbox" aria-label="Workspaces">
                          {filtered.map((workspace, index) => {
                            return (
                              <li key={workspace.id} id={`${id}-option-${workspace.id || 'default'}`} ref={index === activeIndex ? activeOption : undefined} className={`workspace-picker__option${index === activeIndex ? ' workspace-picker__option--active' : ''}`} role="option" aria-selected={workspace.id === (workspaceId || '')} onMouseDown={event => event.preventDefault()} onClick={() => select(workspace.id)}>
                                {workspace.name}
                              </li>
                            )
                          })}
                        </ul>
                        {!filtered.length && <p className="workspace-picker__empty" role="status">No matching workspaces.</p>}
                        <button ref={addButton} type="button" className="workspace-picker__add" onClick={startAdding} onKeyDown={event => {
                          if (event.key !== 'ArrowUp') return
                          event.preventDefault()
                          input.current?.focus()
                          setActiveIndex(filtered.length - 1)
                        }}>Add new</button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          </DevScope>
        </div>
        {!inline && <p id={`${id}-hint`} className="workspace-picker__hint">{loading ? 'Loading workspaces…' : disabled ? 'Finish the current chat action before switching workspaces.' : 'Chat and Files share this workspace. Switching opens a fresh chat view.'}</p>}
        {error && (
          <DevScope id="obi80t7">
            <div className="workspace-picker__error row" role="alert">
              <span>{error}</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => setReload(current => current + 1)} disabled={unavailable}>Reload workspaces</Button>
            </div>
          </DevScope>
        )}
      </section>
    </DevScope>
  )
}

export default WorkspacePicker
