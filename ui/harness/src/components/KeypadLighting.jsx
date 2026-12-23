import { useEffect, useRef, useState } from 'react'
import { Button, DevScope, FormColorPicker, FormRange } from 'component-library'
import { requestKeypadLighting } from '../keypadLighting'

// The indexes are the Q0 Max VIA effect IDs. Offer custom modes only if already in use.
const effects = [
  'Off', 'Solid color', 'Breathing', 'Band spiral', 'Cycle all', 'Cycle left to right',
  'Cycle up and down', 'Rainbow chevron', 'Cycle out and in', 'Dual cycle out and in',
  'Pinwheel', 'Spiral', 'Dual beacon', 'Rainbow beacon', 'Jellybean raindrops',
  'Pixel rain', 'Typing heatmap', 'Digital rain', 'Reactive simple', 'Reactive multiwide',
  'Reactive multinexus', 'Splash', 'Solid splash', 'Per-key RGB', 'Mix RGB'
]

const hasColor = effect => [1, 2, 3, 18, 19, 20, 22].includes(effect)
const hasSpeed = effect => effect > 1 && effect < 23
const matches = (a, b) => Object.keys(a).every(key => a[key] === b[key])

// VIA stores hue and saturation as bytes and uses matrix brightness for HSV value.
const toHex = ({ hue, saturation, brightness }) => {
  const channel = offset => {
    const k = (offset + hue * 6 / 256) % 6
    const value = brightness * (1 - saturation / 255 * Math.max(0, Math.min(k, 4 - k, 1)))
    return Math.round(value).toString(16).padStart(2, '0')
  }
  return `#${channel(5)}${channel(3)}${channel(1)}`
}

const fromHex = (hex, current) => {
  const [red, green, blue] = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16))
  const brightness = Math.max(red, green, blue)
  const delta = brightness - Math.min(red, green, blue)
  if (!brightness) return { brightness }
  if (!delta) return { brightness, hue: current.hue, saturation: 0 }
  const sector = brightness === red ? (green - blue) / delta
    : brightness === green ? (blue - red) / delta + 2 : (red - green) / delta + 4
  return {
    brightness,
    hue: Math.round((sector + 6) * 256 / 6) % 256,
    saturation: Math.round(delta * 255 / brightness)
  }
}

const LightingRange = ({ devId, name, label, value, change }) => {
  const id = `keypad-${name}`
  const percent = `${Math.round(value / 255 * 100)}%`
  return (
    <DevScope id={devId}>
      <div className="field">
        <label className="field__label" htmlFor={id}>{label} · {percent}</label>
        <FormRange max={255} showValue={false} aria-valuetext={percent}
          field={{ name: id, value, onChange: event => change({ [name]: event.target.value }) }} />
      </div>
    </DevScope>
  )
}

const KeypadLighting = ({ devId, onPreview }) => {
  const connection = useRef(null)
  const [session, setSession] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const { original, saved, draft } = session || {}
  const unknownEffect = original && !effects[original.effect]
  const color = draft && hasColor(draft.effect) ? toHex(draft) : ''
  const supported = window.isSecureContext && navigator.hid

  useEffect(() => {
    onPreview(color)
  }, [color, onPreview])

  const disconnect = (reason = '') => {
    const active = connection.current
    connection.current = null
    active?.adapter?.close()
    setSession(null)
    setBusy('')
    setMessage('')
    setError(reason)
  }

  useEffect(() => {
    const unplug = event => {
      if (event.device === connection.current?.adapter?.device) disconnect('Keypad disconnected. Reconnect over USB.')
    }
    navigator.hid?.addEventListener('disconnect', unplug)
    return () => {
      navigator.hid?.removeEventListener('disconnect', unplug)
      const active = connection.current
      connection.current = null
      // Let an explicit save finish if the panel closes between field writes.
      if (!active?.saving) active?.adapter?.close()
    }
  }, [])

  const connect = async () => {
    if (connection.current) return
    const active = {}
    connection.current = active
    setBusy('Connecting…')
    setError('')
    try {
      active.adapter = await requestKeypadLighting()
      if (connection.current !== active) return active.adapter?.close()
      if (!active.adapter) return disconnect()
      const settings = await active.adapter.read()
      if (connection.current !== active) return
      setSession({ original: settings, saved: settings, draft: settings })
      setBusy('')
    } catch (err) {
      if (connection.current === active) disconnect(err.message || 'Could not read keypad lighting.')
    }
  }

  const save = async () => {
    const active = connection.current
    if (!active || active.saving) return
    active.saving = true
    setBusy('Saving…')
    setMessage('')
    try {
      const settings = await active.adapter.save(draft)
      if (connection.current !== active) return
      setSession({ original, saved: settings, draft: settings })
      setMessage('Lighting saved to the keypad.')
      setBusy('')
    } catch (err) {
      if (connection.current === active) disconnect(`${err.message} Some changes may have been saved. Reconnect to read the keypad.`)
    } finally {
      active.saving = false
      if (connection.current !== active) active.adapter.close()
    }
  }

  const change = values => {
    setMessage('')
    setSession({ ...session, draft: { ...draft, ...values } })
  }

  const useAccent = () => {
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    change({ effect: hasColor(draft.effect) ? draft.effect : 1, ...fromHex(accent, draft) })
  }

  const accentButton = (
    <Button devId="n1vqxzm" type="button" variant="secondary" size="sm" onClick={useAccent}>Use app accent</Button>
  )

  return (
    <DevScope id={devId} state={{ connected: Boolean(session), busy: Boolean(busy) }}>
      <section className="keypad__editor card-section column" aria-label="Keypad lighting">
        <div className="keypad__heading">
          <h3>Lighting</h3>
          {session && (
            <Button devId="6j25qon" type="button" size="sm" variant="ghost" disabled={!!busy}
              onClick={() => disconnect()}>Disconnect</Button>
          )}
        </div>
        {!supported ? (
          <p className="hint">Open Harness over HTTPS or localhost in a desktop browser with WebHID, such as Brave, Chrome or Edge.</p>
        ) : !session ? (
          <>
            <p className="hint">Plug in your Q0 Max with a USB cable and select it in the browser. Connecting reads your current lighting without changing it.</p>
            <Button devId="d6e76y8" type="button" variant="primary" size="sm" disabled={!!busy} onClick={connect}>
              {busy || 'Connect via USB'}
            </Button>
          </>
        ) : (
          <fieldset className="keypad__lighting column" disabled={!!busy}>
            <DevScope id="rqhle5o" state={{ effect: draft.effect }}>
              <label className="field">
                <span className="field__label">Effect</span>
                <select className="select" value={draft.effect} disabled={unknownEffect}
                  onChange={event => change({ effect: Number(event.target.value) })}>
                  {effects.slice(0, 23).map((name, id) => {
                    return <option key={id} value={id}>{name}</option>
                  })}
                  {original.effect >= 23 && (
                    <option value={original.effect}>{effects[original.effect] || `Current effect (${original.effect})`}</option>
                  )}
                </select>
              </label>
            </DevScope>
            {unknownEffect ? (
              <p className="hint">This firmware uses an unrecognized effect. You can still adjust brightness.</p>
            ) : color ? (
              <div className="field">
                <label className="field__label" htmlFor="keypad-color">Color</label>
                <div className="keypad__code">
                  <DevScope id="rpvlzgx">
                    <FormColorPicker field={{ name: 'keypad-color', value: color,
                      onChange: event => change(fromHex(event.target.value, draft)) }} />
                  </DevScope>
                  {accentButton}
                </div>
              </div>
            ) : (
              <div className="keypad__feedback">
                <p className="hint">Choose Solid color for a single shade, or use the app accent as a solid color.</p>
                {accentButton}
              </div>
            )}
            {draft.effect !== 0 && <LightingRange devId="b428vxv" name="brightness" label="Brightness" value={draft.brightness} change={change} />}
            {hasSpeed(draft.effect) && <LightingRange devId="mjzlanu" name="speed" label="Speed" value={draft.speed} change={change} />}
            <div className="keypad__actions">
              <Button devId="51d6s9l" type="button" variant="primary" size="sm" disabled={matches(draft, saved)} onClick={save}>
                {busy || 'Save to keypad'}
              </Button>
              <Button devId="yt98o79" type="button" variant="ghost" size="sm" disabled={matches(draft, original)}
                onClick={() => change(original)}>Restore original</Button>
            </div>
            <p className="hint" role="status">{message || 'Restore original loads the settings from when you connected. Save to apply changes.'}</p>
          </fieldset>
        )}
        {error && <p className="hint hint--error" role="alert">{error}</p>}
      </section>
    </DevScope>
  )
}

export default KeypadLighting
