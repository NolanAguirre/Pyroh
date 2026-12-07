import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import api from '../../api'
import CopyButton from '../../common/CopyButton'
import TabStrip from '../TabStrip/tabStrip'
import TerminalPanel from './TerminalPanel'
import PreparedTerminalCommand from './PreparedTerminalCommand'
import ensureWorkspaceTerminal from './ensureWorkspaceTerminal'
import { DEFAULT_SIZE, connectionLabel, errorText } from './terminalUtils'
import './Terminal.css'
import './WorkspaceTerminal.css'

const WorkspaceTerminalSession = ({ workspace }) => {
  const [terminals, setTerminals] = useState([])
  const [activeId, setActiveId] = useState(null)
  const [statuses, setStatuses] = useState({})
  const [commandOutputs, setCommandOutputs] = useState({})
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const creatingRef = useRef(false)
  const [error, setError] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const { id, cwd } = workspace
  const status = statuses[activeId]
  const activeOutput = commandOutputs[activeId] ?? ''
  const activeTerminal = terminals.find((terminal) => terminal.id === activeId)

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

  const onCommandOutput = useCallback((terminalId, text) => {
    const output = text ?? ''
    setCommandOutputs((prev) => prev[terminalId] === output ? prev : { ...prev, [terminalId]: output })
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
          <CopyButton
            key={activeId}
            className="workspace-terminal__copy"
            label="Copy last command output"
            text={activeOutput}
            disabled={!activeOutput}
          />
        </div>
        {error && (
          <DevScope id="k4pex4k" state={{ error: true }}>
            <p className="workspace-terminal__message" role="alert">{error}</p>
          </DevScope>
        )}
        {activeTerminal?.preparedState && (
          <PreparedTerminalCommand
            key={activeTerminal.id}
            devId="609053s"
            terminal={activeTerminal}
            disabled={!status?.connected || status?.exited}
            onChange={(next) => setTerminals((current) => current.map((item) => item.id === next.id ? next : item))}
          />
        )}
        <div className="workspace-terminal__body">
          {terminals.map((terminal) => (
            <TerminalPanel
              key={terminal.id}
              terminal={terminal}
              active={terminal.id === activeId}
              focused={false}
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
