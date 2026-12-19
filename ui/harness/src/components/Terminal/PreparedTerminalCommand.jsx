import { useEffect, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import api from '../../api'
import { errorText } from './terminalUtils'
import './PreparedTerminalCommand.css'

const PreparedTerminalCommand = ({ terminal, focused, disabled, onSubmitting, onChange }) => {
  const [command, setCommand] = useState(terminal.preparedCommand || '')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState(null)
  const submitting = useRef(false)
  const inputRef = useRef(null)
  const ready = !disabled && !running && Boolean(command.trim())

  useEffect(() => {
    const input = inputRef.current
    input.setSelectionRange(input.value.length, input.value.length)
  }, [])

  useEffect(() => {
    if (focused && !disabled) inputRef.current?.focus({ preventScroll: true })
  }, [focused, disabled])

  const run = async (event) => {
    event.preventDefault()
    if (submitting.current || !ready || terminal.preparedState !== 'pending') return
    submitting.current = true
    onSubmitting(true)
    setRunning(true)
    setError(null)
    try {
      const result = await api.runPreparedTerminal(terminal.id, terminal.workspaceId, terminal.sessionId, command)
      onChange(result.terminal)
    } catch (err) {
      setError(errorText(err))
      try {
        const result = await api.getPreparedTerminal(terminal.id, terminal.workspaceId, terminal.sessionId)
        if (result.terminal.preparedState === 'pending') onSubmitting(false)
        onChange(result.terminal)
      } catch {
        // The run endpoint also prevents duplicate submission after a lost response.
        onSubmitting(false)
      }
    } finally {
      submitting.current = false
      setRunning(false)
    }
  }

  const handleKeyDown = (event) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.stopPropagation()
    if (event.shiftKey || event.metaKey || event.altKey || event.ctrlKey) return
    event.preventDefault()
    if (!event.repeat && ready) event.currentTarget.form.requestSubmit()
  }

  return (
    <DevScope id="609053s" state={{ running, error: Boolean(error) }}>
      <form className="prepared-terminal column" onSubmit={run}>
        <label className="prepared-terminal__prompt row">
          <span aria-hidden="true">$</span>
          <textarea
            ref={inputRef}
            className="prepared-terminal__command"
            aria-label="Terminal command"
            value={command}
            onChange={(event) => setCommand(event.target.value)}
            onKeyDown={handleKeyDown}
            disabled={disabled}
            readOnly={running}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
          />
        </label>
        {error && (
          <DevScope id="3glculu" state={{ error: true }}>
            <p className="prepared-terminal__error" role="alert">{error}</p>
          </DevScope>
        )}
        <div className="prepared-terminal__actions row">
          <span className="prepared-terminal__hint">Enter to run · Shift+Enter for a new line</span>
          <Button type="submit" variant="primary" size="sm" disabled={!ready}>
            {running ? 'Sending…' : 'Run'}
          </Button>
        </div>
      </form>
    </DevScope>
  )
}

export default PreparedTerminalCommand
