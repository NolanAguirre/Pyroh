import { useRef, useState } from 'react'
import { Button } from 'component-library'
import { DEFAULT_HOTKEYS, DEFAULT_NEW_SESSION_HOTKEYS, HOTKEY_ACTIONS, formatHotkey, hotkeyFromEvent } from '../hotkeys'

const GROUPS = [
  { scope: 'global', label: 'Global key bindings', hint: 'New chat uses the default model and settings in the current workspace, including while typing. Shortcuts pause for popups, recording, composition, and terminals.' },
  { scope: 'nonInput', label: 'Non-input-focused key bindings', hint: 'Active outside inputs, editable controls, code editors, and terminals. Panels must be enabled for the workspace.' },
]

const HotkeySettings = ({ hotkeys, changeHotkey, ready, saving, error, notice }) => {
  const [recording, setRecording] = useState(null)
  const [hint, setHint] = useState('')
  const recordedSpace = useRef(false)

  const cancel = () => {
    setRecording(null)
    setHint('')
  }

  const record = (event, action) => {
    if (recording !== action || event.key === 'Tab') return
    if (event.key === ' ') recordedSpace.current = true
    event.preventDefault()
    event.stopPropagation()
    if (event.isComposing || event.keyCode === 229 || event.repeat) return
    if (event.key === 'Escape') {
      cancel()
      return
    }
    const binding = hotkeyFromEvent(event, action)
    if (!binding) {
      setHint(action === 'newChat' ? 'Use Ctrl, Alt, or Meta with a key, or F1–F12.' : 'Press a key, with optional modifiers. Tab moves focus and Escape cancels.')
      return
    }
    changeHotkey(action, binding)
    cancel()
  }

  return (
    <div className="ui-settings__hotkeys" data-hotkey-recorder>
      {GROUPS.map(({ scope, label, hint: groupHint }) => {
        return (
          <section className="ui-settings__hotkey-group" key={scope} aria-label={label}>
            <h3 className="ui-settings__hotkey-heading">{label}</h3>
            <p className="hint">{groupHint}</p>
            {HOTKEY_ACTIONS.filter((action) => action.scope === scope).map(({ id, label: actionLabel }) => {
              return (
                <div className="ui-settings__hotkey-row" key={id}>
                  <span className="field__label">{actionLabel}</span>
                  <div className="ui-settings__hotkey-actions">
                    <Button
                      variant="secondary"
                      disabled={!ready || saving}
                      aria-label={`${actionLabel} shortcut: ${formatHotkey(hotkeys[id])}. Press to rebind.`}
                      aria-pressed={recording === id}
                      onClick={() => { setRecording(id) }}
                      onKeyDown={(event) => record(event, id)}
                      onKeyUp={(event) => {
                        if (event.key === ' ' && recordedSpace.current) {
                          event.preventDefault()
                          recordedSpace.current = false
                        }
                      }}
                      onBlur={cancel}
                    >
                      {recording === id ? 'Press a shortcut…' : formatHotkey(hotkeys[id])}
                    </Button>
                    <Button variant="ghost" size="sm" disabled={!ready || saving || !hotkeys[id]} onClick={() => changeHotkey(id, null)}>Disable</Button>
                    <Button variant="ghost" size="sm" disabled={!ready || saving} onClick={() => changeHotkey(id, DEFAULT_HOTKEYS[id])}>Reset</Button>
                  </div>
                </div>
              )
            })}
          </section>
        )
      })}
      <p className="hint">Assigning or resetting a shortcut disables any conflicting binding, including a default binding.</p>
      <p className="hint">Workspace picker: arrows and Enter navigate. Digits 1–9 select the displayed rows outside the filter. Tab focuses the filter for typing.</p>
      <p className="hint">With New chat enabled, hold Tab outside inputs and press {Object.entries(DEFAULT_NEW_SESSION_HOTKEYS).map(([key, provider]) => `${key.toUpperCase()} for ${provider[0].toUpperCase() + provider.slice(1)}`).join(', ')} to start a session.</p>
      <p className="hint" aria-live="polite">{saving ? 'Saving…' : hint || (recording ? 'Escape cancels. Tab moves focus.' : notice || 'Select a shortcut to rebind it.')}</p>
      {error && <p className="hint hint--error" role="alert">{error}</p>}
    </div>
  )
}

export default HotkeySettings
