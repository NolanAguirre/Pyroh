import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import { KEYPAD_KEYS, conflictingHotkey, keypadCode, keyForCode, sharedCode } from '../keypad'
import KeypadLighting from './KeypadLighting'
import '../styles/keypad.css'

const keys = KEYPAD_KEYS.slice(0, -2)
const turns = KEYPAD_KEYS.slice(-2)

const keyName = key => {
  if (key.id === 'knob') return 'Knob press'
  if (turns.includes(key)) return `Knob · ${key.label}`
  if (key.id.startsWith('Numpad')) return `Numpad ${key.label}`
  return key.label
}

const KeypadButton = ({ devId, item, selected, action, select }) => {
  const turn = turns.includes(item)
  const description = `${keyName(item)} · ${action || 'Unassigned'}`
  return (
    <DevScope id={devId} state={{ id: item.id, selected }}>
      <button
        type="button"
        className={turn ? 'keypad__turn' : 'keypad__key'}
        data-key={item.id}
        aria-label={description}
        aria-pressed={selected}
        title={description}
        onClick={() => select(item)}
      >
        <span className="keypad__legend">
          {turn && (
            <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 8a7 7 0 1 1 1 7M3 3v5h5" />
            </svg>
          )}
          {item.label}
        </span>
        {action && <span className="keypad__assignment">{action}</span>}
      </button>
    </DevScope>
  )
}

const KeypadSettings = ({ bindings, actions, onChange, ready, saving, refresh, error, hotkeys }) => {
  const heading = useRef(null)
  const learnButton = useRef(null)
  const pendingNotice = useRef(null)
  const [selected, setSelected] = useState(keys[0])
  const [learning, setLearning] = useState(false)
  const [lighting, setLighting] = useState(false)
  const [previewColor, setPreviewColor] = useState('')
  const [notice, setNotice] = useState('')
  const busy = !ready || saving
  const { id } = selected
  const { code, action } = bindings[id] || { code: selected.code, action: '' }
  const current = actions.find(item => item.id === action)
  const shortcut = conflictingHotkey(hotkeys, code)
  const assigned = KEYPAD_KEYS.filter(item => bindings[item.id]?.action)
  const otherOwner = value => assigned.find(item => item.id !== id && bindings[item.id].code === value)
  const owner = otherOwner(code)

  const select = (item, message = '') => {
    pendingNotice.current = null
    setLighting(false)
    setSelected(item)
    setLearning(false)
    setNotice(message)
  }

  const save = async (nextCode, nextAction, message) => {
    const binding = !nextAction && nextCode === selected.code ? null : { code: nextCode, action: nextAction }
    pendingNotice.current = id
    setLearning(false)
    setNotice('')
    const saved = await onChange(id, binding)
    if (saved && pendingNotice.current === id) setNotice(message)
  }

  const handleKey = useEffectEvent(event => {
    if (lighting) return
    if (event.key === 'Tab') {
      if (learning) select(selected)
      return
    }
    if (event.key === 'Escape') {
      if (learning) {
        event.preventDefault()
        event.stopPropagation()
        select(selected, 'Learning canceled.')
      }
      return
    }

    const value = keypadCode(event)
    if (learning) {
      if (event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      if (!value) {
        setNotice('Press one key without modifiers.')
        return
      }
      const conflict = otherOwner(value)
      if (conflict) {
        setNotice(`${value} is assigned to ${keyName(conflict)}. Clear that action first or press another key.`)
        return
      }
      save(value, action, `Learned ${value}.`)
      return
    }

    const match = keyForCode(bindings, value)
    if (!match) return
    if (!value.startsWith('Numpad') && event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return
    if (['Space', 'Enter'].includes(value) && event.target.closest?.('button, a, summary')) return
    event.preventDefault()
    event.stopPropagation()
    select(match, `Detected ${value}.`)
  })

  useEffect(() => {
    heading.current.focus({ preventScroll: true })
    const preview = event => handleKey(event)
    window.addEventListener('keydown', preview, true)
    return () => window.removeEventListener('keydown', preview, true)
  }, [])

  const renderKey = item => {
    const actionId = bindings[item.id]?.action
    const label = actionId && (actions.find(option => option.id === actionId)?.label || 'Unavailable')
    return <KeypadButton devId="7n0yvwf" key={item.id} item={item} selected={item === selected} action={label} select={select} />
  }

  return (
    <div className="keypad column" data-hotkey-recorder>
      <header className="keypad__header">
        <h2 ref={heading} tabIndex={-1}>Keychron Q0 Max</h2>
        <p className="hint">{lighting ? 'Choose a lighting effect for the whole keypad.' : 'Click a key or press it to preview.'} Actions pause while this panel is open.</p>
        <DevScope id="1gkinwt">
          <button type="button" hidden={lighting || busy} className="keypad__skip" onClick={() => learnButton.current.focus()}>
            Edit selected key
          </button>
        </DevScope>
        <div className="keypad__views row" role="group" aria-label="Keypad settings">
          <Button devId="vtn6qvu" type="button" size="sm" variant={lighting ? 'secondary' : 'primary'}
            aria-pressed={!lighting} onClick={() => setLighting(false)}>Bindings</Button>
          <Button devId="nwgfgp3" type="button" size="sm" variant={lighting ? 'primary' : 'secondary'}
            aria-pressed={lighting} onClick={() => {
              pendingNotice.current = null
              setLearning(false)
              setNotice('')
              setLighting(true)
            }}>Lighting</Button>
        </div>
      </header>
      <div className="keypad__layout">
        <div className={lighting && previewColor ? 'keypad__device keypad__device--lit' : 'keypad__device'}
          role="group" aria-label="Keypad layout"
          style={lighting && previewColor ? { '--keypad-light': previewColor } : undefined}>
          <div className="keypad__grid">{keys.map(renderKey)}</div>
          <div className="keypad__turns">{turns.map(renderKey)}</div>
        </div>
        <div hidden={!lighting}>
          <KeypadLighting devId="6lr2030" onPreview={setPreviewColor} />
        </div>
        <div className="keypad__settings column" hidden={lighting}>
          <DevScope id="uxryuzv" state={{ id, learning, ready, saving }}>
            <section className="keypad__editor card-section column" aria-label="Selected key">
              <div className="keypad__heading">
                <h3 aria-live="polite">{keyName(selected)}</h3>
                <span className="hint">{assigned.length} of {KEYPAD_KEYS.length} assigned</span>
              </div>
              <div className="field">
                <span className="field__label">Browser code</span>
                <div className="keypad__code">
                  <code>{code || 'No code'}</code>
                  <Button devId="64fa75v" ref={learnButton} type="button" size="sm" disabled={busy} variant={learning ? 'primary' : 'secondary'}
                    aria-pressed={learning} onClick={() => {
                      setNotice('')
                      setLearning(!learning)
                    }}>
                    {learning ? 'Cancel' : 'Learn code'}
                  </Button>
                </div>
                {!code && !learning && <p className="hint">Learn a code before choosing an action.</p>}
                {code !== selected.code && <p className="hint">Factory code · {selected.code || 'None'}</p>}
              </div>
              <DevScope id="hddryen" state={{ action }}>
                <label className="field">
                  <span className="field__label">Harness action</span>
                  <select className="select" value={action} disabled={busy || learning || !code || Boolean(owner)}
                    onChange={event => save(code, event.target.value, event.target.value ? 'Action saved.' : 'Action cleared.')}>
                    <option value="">Unassigned</option>
                    {action && !current && <option value={action} disabled>Unavailable action</option>}
                    {actions.map(option => {
                      return (
                        <option key={option.id} value={option.id} disabled={!option.available}>
                          {option.label}{option.available ? '' : ' (unavailable)'}
                        </option>
                      )
                    })}
                  </select>
                </label>
              </DevScope>
              <div className="keypad__feedback" aria-live="polite">
                {!ready && !error && <p className="hint">Loading bindings…</p>}
                {saving && <p className="hint">Saving binding…</p>}
                {['nextWorkspace', 'previousWorkspace'].includes(action) && (
                  <p className="hint">Move through the workspace list with favorites first. Press Enter to switch or Escape to cancel.</p>
                )}
                {learning && <p className="keypad__listening">Press a single key. Escape cancels.</p>}
                {notice && <p className={learning ? 'hint hint--warn' : 'hint'}>{notice}</p>}
                {owner && <p className="hint hint--warn">{code} belongs to {keyName(owner)}. Clear its action or learn another code.</p>}
                {sharedCode(code) && (
                  <p className="hint hint--warn">
                    Binding {code} takes over that key on every keyboard, even while typing.
                    {code === 'Tab' && ' It can interrupt focus navigation.'}
                    {code === 'Escape' && ' It can replace the usual cancel shortcut.'}
                  </p>
                )}
                {shortcut && <p className="hint hint--warn">A keypad action takes priority over “{shortcut}” on this code.</p>}
              </div>
              {error && <p className="hint hint--error" role="alert">{error}</p>}
              <div className="keypad__actions">
                {error && <Button devId="vc0s0xq" type="button" variant="secondary" size="sm" onClick={refresh}>Reload bindings</Button>}
                <Button devId="85xj9mb" type="button" variant="secondary" size="sm" disabled={busy || learning || !action}
                  onClick={() => save(code, '', 'Action cleared.')}>Clear action</Button>
                <Button devId="w4vgxke" type="button" variant="ghost" size="sm" disabled={busy || learning || !bindings[id]}
                  onClick={() => save(selected.code, '', 'Factory key restored.')}>Reset key</Button>
              </div>
            </section>
          </DevScope>
          <div className="keypad__notes column">
            <p className="hint">Bindings save automatically on this Harness machine and work across domains. While Harness has focus, assigned keys work in chat, other inputs, editors and terminals. Shortcuts pause in popups and while composing text with an input method.</p>
            <p className="hint">Browsers see the same code across keyboards. Here, Tab moves focus and Escape closes the panel.</p>
            <p className="hint">Silent Fn or macro keys and system volume controls may need remapping in QMK/VIA. Give each a distinct F13–F24 code, then learn it here.</p>
          </div>
        </div>
      </div>
    </div>
  )
}

export default KeypadSettings
