import { useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import { DEFAULT_HOTKEYS, DEFAULT_NEW_SESSION_HOTKEYS, HOTKEY_ACTIONS, conflictsWithSubmit, formatHotkey, hotkeyFromEvent, isGlobalHotkey } from '../hotkeys'

const GROUPS = [
  { scope: 'global', label: 'Global key bindings', hint: 'New chat uses the current workspace defaults. Dictation controls the active chat, including while typing in its prompt. Shortcuts pause in popups, terminals, and during text composition.' },
  { scope: 'nonInput', label: 'Non-input-focused key bindings', hint: 'Active outside inputs, editable controls, code editors, and terminals. Panels must be enabled for the workspace.' },
]

const HotkeySettings = ({ devId, hotkeys, changeHotkey, ready, saving, error, notice }) => {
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
      if (conflictsWithSubmit(event, action)) {
        setHint('Ctrl+Enter and Meta+Enter are reserved for sending messages.')
        return
      }
      setHint(isGlobalHotkey(action) ? 'Use Ctrl, Alt, or Meta with a key, or F1–F12.' : 'Press a key, with optional modifiers. Tab moves focus and Escape cancels.')
      return
    }
    changeHotkey(action, binding)
    cancel()
  }

  const node = (
    <div className="ui-settings__hotkeys" data-hotkey-recorder>
      <div className="ui-settings__hotkey-groups">
        {GROUPS.map(({ scope, label, hint: groupHint }) => {
          return (
            <DevScope id="9cfjdgn" key={scope} state={{ scope }}>
              <section className="ui-settings__hotkey-group" aria-label={label}>
                <h3 className="ui-settings__hotkey-heading">{label}</h3>
                <p className="hint">{groupHint}</p>
                <div className="ui-settings__hotkey-list">
                  {HOTKEY_ACTIONS.filter((action) => action.scope === scope).map(({ id, label: actionLabel }) => {
                    return (
                      <DevScope id="oqc48gr" key={id} state={{ id, recording: recording === id }}>
                        <div className="ui-settings__hotkey-row">
                          <span className="field__label">{actionLabel}</span>
                          <div className="ui-settings__hotkey-actions">
                            <Button
                              devId="493b5r4"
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
                            <Button devId="7xditb9" variant="ghost" size="sm" disabled={!ready || saving || !hotkeys[id]} onClick={() => changeHotkey(id, null)}>Disable</Button>
                            <Button devId="9hbjdfv" variant="ghost" size="sm" disabled={!ready || saving} onClick={() => changeHotkey(id, DEFAULT_HOTKEYS[id])}>Reset</Button>
                          </div>
                        </div>
                      </DevScope>
                    )
                  })}
                </div>
              </section>
            </DevScope>
          )
        })}
      </div>
      <p className="hint">Assigning or resetting a shortcut disables any conflicting binding, including a default binding.</p>
      <p className="hint">Workspace picker: arrows and Enter navigate. Digits 1–9 select the displayed rows outside the filter. Tab focuses the filter for typing.</p>
      <p className="hint">With New chat enabled, hold Tab outside inputs and press {Object.entries(DEFAULT_NEW_SESSION_HOTKEYS).map(([key, provider]) => `${key.toUpperCase()} for ${provider[0].toUpperCase() + provider.slice(1)}`).join(', ')} to start a session.</p>
      <p className="hint" aria-live="polite">{saving ? 'Saving…' : hint || (recording ? 'Escape cancels. Tab moves focus.' : notice || 'Select a shortcut to rebind it.')}</p>
      {error ? <DevScope id="c366c31"><p className="hint hint--error" role="alert">{error}</p></DevScope> : null}
    </div>
  )

  return devId ? <DevScope id={devId} state={{ recording, saving, ready }}>{node}</DevScope> : node
}

export default HotkeySettings
