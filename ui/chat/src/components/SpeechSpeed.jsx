import { useEffect, useId, useRef, useState } from 'react'
import { Button } from 'component-library'
import createChatApi from '../common/chatApi.js'
import SpeechVoiceSettings from './SpeechVoiceSettings'

const api = createChatApi()
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
const MIN_SPEED = 0.25
const MAX_SPEED = 4

const SpeechSpeed = () => {
  const id = useId()
  const request = useRef(null)
  const [speed, setSpeed] = useState(1)
  const [custom, setCustom] = useState(false)
  const [customSpeed, setCustomSpeed] = useState('1')
  const [loaded, setLoaded] = useState(false)
  const [pending, setPending] = useState(true)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('Loading speed…')

  const update = async (value, customSelection = custom) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setPending(true)
    setError('')
    setStatus(value === undefined ? 'Loading speed…' : 'Saving speed…')
    try {
      const settings = value === undefined
        ? await api.getUiSettings({ signal: controller.signal })
        : await api.saveChatgptTtsSpeed(value, { signal: controller.signal })
      if (controller.signal.aborted) return
      const savedSpeed = settings.chatgptTtsSpeed
      const nextSpeed = Number.isFinite(savedSpeed) && savedSpeed >= MIN_SPEED && savedSpeed <= MAX_SPEED ? savedSpeed : 1
      setSpeed(nextSpeed)
      setCustomSpeed(String(nextSpeed))
      setCustom(value === undefined ? !SPEEDS.includes(nextSpeed) : customSelection)
      setLoaded(true)
      setStatus(value === undefined ? '' : 'Speed saved. Applies to the next read-aloud request.')
    } catch (failure) {
      if (controller.signal.aborted) return
      setError(failure.message)
      setStatus('')
    } finally {
      if (!controller.signal.aborted) setPending(false)
    }
  }

  useEffect(() => {
    update()
    return () => request.current?.abort()
  }, [])

  const selectSpeed = event => {
    const value = event.target.value
    if (value === 'custom') {
      setCustom(true)
      setCustomSpeed(String(speed))
      setError('')
      setStatus('')
      return
    }
    update(Number(value), false)
  }

  const saveCustomSpeed = () => {
    if (pending || !loaded) return
    const value = Number(customSpeed)
    if (!customSpeed.trim() || !Number.isFinite(value) || value < MIN_SPEED || value > MAX_SPEED) {
      setError(`Enter a speed from ${MIN_SPEED} to ${MAX_SPEED}.`)
      setStatus('')
      return
    }
    update(value)
  }

  return (
    <div className="speech-speed column" aria-busy={pending}>
      <label className="speech-speed__control row" htmlFor={id}>
        <span>GPT read-aloud speed</span>
        <select id={id} value={custom ? 'custom' : speed} disabled={pending || !loaded} onChange={selectSpeed} aria-describedby={`${id}-status ${id}-error`}>
          {SPEEDS.map(value => <option key={value} value={value}>{value}×</option>)}
          <option value="custom">Custom</option>
        </select>
      </label>
      {custom && <div className="speech-speed__custom column">
        <div className="speech-speed__control row">
          <label htmlFor={`${id}-custom`}>Custom speed</label>
          <input id={`${id}-custom`} type="number" min={MIN_SPEED} max={MAX_SPEED} step="any"
            value={customSpeed} disabled={pending || !loaded}
            aria-describedby={`${id}-hint ${id}-status ${id}-error`} aria-invalid={Boolean(error)}
            onChange={event => {
              setCustomSpeed(event.target.value)
              setError('')
              setStatus('')
            }}
            onKeyDown={event => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              saveCustomSpeed()
            }} />
          <Button type="button" variant="ghost" size="sm" disabled={pending || !loaded} onClick={saveCustomSpeed}>Save</Button>
        </div>
        <span id={`${id}-hint`}>0.25–4×, for example 1.3 or 2.3.</span>
      </div>}
      <span id={`${id}-status`} className="speech-speed__status" role="status">{status}</span>
      <span id={`${id}-error`} className="speech-speed__error" role="alert">{error}</span>
      <details>
        <summary>Voice and pronunciation settings</summary>
        <SpeechVoiceSettings />
      </details>
      {error && !loaded && <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => update()}>Retry loading speed</Button>}
    </div>
  )
}

export default SpeechSpeed
