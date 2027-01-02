import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { DevScope, Terminal } from 'component-library'
import PreparedTerminalCommand from './PreparedTerminalCommand'
import useTerminalSocket from './useTerminalSocket'

const TerminalPanel = ({ terminal, active, focused = active, closing, onChange, onStatus, onName, onCommandOutput, inputRef }) => {
  const termRef = useRef(null)
  const [size, setSize] = useState(null)
  const socket = useTerminalSocket(terminal.id, termRef, onName, onCommandOutput)
  const { connected, exited, exitCode, input, resize, submission } = socket
  const pending = terminal.preparedState === 'pending' && !submission && !terminal.exited && !exited
  const preparedError = submission?.error || terminal.preparedError
  const focusAfterRun = useRef(false)
  const canInput = connected && !exited && !terminal.exited && !closing && !pending

  useImperativeHandle(inputRef, () => active && canInput ? {
    paste: (text) => termRef.current?.paste(text),
    enter: () => input('\r'),
  } : null, [active, canInput, input])

  useEffect(() => {
    if (pending || !focusAfterRun.current) return
    focusAfterRun.current = false
    if (active && !exited && !terminal.exited) termRef.current?.focus()
  }, [pending, active, exited, terminal.exited])

  useEffect(() => {
    onStatus(terminal.id, { connected, exited, exitCode, canInput, submission, cols: size?.cols, rows: size?.rows })
  }, [onStatus, terminal.id, connected, exited, exitCode, canInput, submission, size])

  const handleResize = useCallback((next) => {
    setSize(next)
    resize(next)
  }, [resize])

  return (
    <DevScope id="zpeg8it" state={{ terminal: terminal.id, active, connected, exited }}>
      <div className={`terminal-panel${active ? '' : ' terminal-panel--hidden'}`}>
        {preparedError && <p className="prepared-terminal__error" role="alert">{preparedError}</p>}
        <Terminal
          devId="9vinm3q"
          ref={termRef}
          focused={focused && !pending}
          onData={input}
          onResize={handleResize}
          className={`terminal-panel__xterm${pending ? ' terminal-panel__xterm--pending' : ''}`}
        />
        {pending && (
          <PreparedTerminalCommand
            terminal={terminal}
            focused={focused}
            disabled={!connected || closing || !active}
            onSubmitting={(value) => { focusAfterRun.current = value }}
            onChange={onChange}
          />
        )}
      </div>
    </DevScope>
  )
}

export default TerminalPanel
