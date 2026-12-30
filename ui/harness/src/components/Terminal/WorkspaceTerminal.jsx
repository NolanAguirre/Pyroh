import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import api from '../../api'
import CopyButton from '../../common/CopyButton'
import { Icon, ICONS } from '../Session/icons'
import TabStrip from '../TabStrip/tabStrip'
import TerminalPanel from './TerminalPanel'
import ensureWorkspaceTerminal from './ensureWorkspaceTerminal'
import { DEFAULT_SIZE, connectionLabel, errorText } from './terminalUtils'
import './Terminal.css'
import './WorkspaceTerminal.css'

const WorkspaceTerminalSession = ({ workspace }) => {
  const [terminals, setTerminals] = useState([])
  const [activeId, setActiveId] = useState(null)
  const [statuses, setStatuses] = useState({})
  const [commandOutputs, setCommandOutputs] = useState({})
  const inputRef = useRef(null)
  const [pasteState, setPasteState] = useState(null)
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const creatingRef = useRef(false)
  const [error, setError] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const { id, cwd } = workspace
  const status = statuses[activeId]
  const readActiveOutput = commandOutputs[activeId]
  const inputDisabled = !status?.canInput || Boolean(pasteState)

  useEffect(() => {
    setPasteState(null)
  }, [activeId, status?.canInput])

  const paste = async () => {
    const target = inputRef.current
    if (!target || inputDisabled) return
    setPasteState('reading')
    let text
    try {
      text = await navigator.clipboard.readText()
    } catch {
      if (target === inputRef.current) setPasteState('manual')
      return
    }
    // A tab change or disconnect invalidates the original input handle.
    if (target !== inputRef.current) return
    setPasteState(null)
    if (text) target.paste(text)
  }

  const pasteManually = (event) => {
    event.preventDefault()
    const text = event.currentTarget.elements.namedItem('pasteText').value
    if (text) inputRef.current?.paste(text)
    setPasteState(null)
  }

  useEffect(() => {
    let cancelled = false
    setTerminals([])
    setActiveId(null)
    setStatuses({})
    setCommandOutputs({})
    setLoading(true)
    setError(null)
    ensureWorkspaceTerminal(id, cwd)
      .then(async (next) => {
        const { terminals: list } = await api.listTerminals(id)
        if (cancelled) return
        const existing = (Array.isArray(list) ? list : []).filter((item) => item.workspaceId === id && !item.exited)
        setTerminals(existing.some((item) => item.id === next.id) ? existing : [...existing, next])
        setActiveId(next.id)
      })
      .catch((err) => {
        if (!cancelled) setError(errorText(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [id, cwd, attempt])

  const onStatus = useCallback((terminalId, next) => {
    setStatuses((prev) => ({ ...prev, [terminalId]: next }))
  }, [])

  const onCommandOutput = useCallback((terminalId, read) => {
    setCommandOutputs((prev) => prev[terminalId] === read ? prev : { ...prev, [terminalId]: read })
  }, [])

  const onName = useCallback((terminalId, name) => {
    if (typeof name !== 'string' || !name) return
    setTerminals((prev) => prev.map((item) => item.id === terminalId ? { ...item, name } : item))
  }, [])

  const create = async () => {
    if (creatingRef.current || loading) return
    creatingRef.current = true
    setCreating(true)
    setError(null)
    try {
      const size = status?.cols && status?.rows ? { cols: status.cols, rows: status.rows } : DEFAULT_SIZE
      const { terminal } = await api.createTerminal(id, size)
      if (!terminal?.id) throw new Error('Unexpected response creating workspace terminal')
      setTerminals((prev) => [...prev, terminal])
      setActiveId(terminal.id)
    } catch (err) {
      setError(errorText(err))
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }

  return (
    <DevScope id="pmsv67n" state={{ active: activeId, tabs: terminals.length, loading, error: Boolean(error) }}>
      <section className="workspace-terminal" aria-label={`${workspace.name} terminal`}>
        <header className="workspace-terminal__header">
          <span className="workspace-terminal__title" title={cwd}>{workspace.name} · Terminal</span>
          {(error || status?.exited) ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={loading || creating}
              onClick={terminals.length ? create : () => setAttempt((value) => value + 1)}
            >
              {error ? 'Retry' : 'New shell'}
            </Button>
          ) : (
            <span className="workspace-terminal__status" title={connectionLabel(status)}>
              {status?.connected ? '' : connectionLabel(status)}
            </span>
          )}
        </header>
        <div className="workspace-terminal__tabs">
          <TabStrip
            devId="uw0m178"
            className="workspace-terminal__strip"
            orientation="horizontal"
            items={terminals.map((item, index) => ({
              id: item.id,
              label: `${item.name || `Terminal ${index + 1}`}${statuses[item.id]?.exited ? ' (exited)' : ''}`,
              title: item.cwd,
            }))}
            activeId={activeId}
            select={setActiveId}
          />
          <CopyButton
            key={activeId}
            className="workspace-terminal__action"
            label="Copy last command output"
            getText={readActiveOutput}
            disabled={!readActiveOutput}
          />
          <button
            type="button"
            className="workspace-terminal__action"
            title="Paste into terminal"
            aria-label="Paste into terminal"
            disabled={inputDisabled}
            onClick={paste}
          >
            <Icon d="M5.5 3H3v11h10V3h-2.5M5.5 1.5h5v3h-5zM5.5 8h5M5.5 11H9" />
          </button>
          <button
            type="button"
            className="workspace-terminal__action"
            title="Send Enter"
            aria-label="Send Enter"
            disabled={inputDisabled}
            onClick={() => inputRef.current?.enter()}
          >
            <Icon d={ICONS.send} />
          </button>
          <Button
            variant="ghost"
            size="sm"
            className="workspace-terminal__add"
            title="New terminal"
            aria-label="New terminal"
            disabled={loading || creating}
            onClick={create}
          >
            +
          </Button>
        </div>
        {pasteState === 'manual' && status?.canInput && (
          <form
            className="workspace-terminal__paste"
            onSubmit={pasteManually}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setPasteState(null)
            }}
          >
            <textarea
              name="pasteText"
              aria-label="Paste text here"
              placeholder="Paste text here"
              rows={2}
              autoFocus
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              required
            />
            <Button type="submit" size="sm">Paste</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setPasteState(null)}>Cancel</Button>
          </form>
        )}
        {error && (
          <DevScope id="k4pex4k" state={{ error: true }}>
            <p className="workspace-terminal__message" role="alert">{error}</p>
          </DevScope>
        )}
        <div className="workspace-terminal__body">
          {terminals.map((terminal) => (
            <TerminalPanel
              key={terminal.id}
              terminal={terminal}
              active={terminal.id === activeId}
              inputRef={terminal.id === activeId ? inputRef : null}
              focused={false}
              onChange={(next) => setTerminals((current) => current.map((item) => item.id === next.id ? next : item))}
              onStatus={onStatus}
              onName={onName}
              onCommandOutput={onCommandOutput}
            />
          ))}
        </div>
      </section>
    </DevScope>
  )
}

const WorkspaceTerminal = ({ workspace }) => (
  <WorkspaceTerminalSession key={`${workspace.id}:${workspace.cwd}`} workspace={workspace} />
)

export default WorkspaceTerminal
