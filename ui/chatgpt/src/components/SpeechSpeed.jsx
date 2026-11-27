import { useEffect, useId, useRef, useState } from 'react'
import { Button } from 'component-library'
import createChatApi from '../common/chatApi.js'
import SpeechVoiceSettings from './SpeechVoiceSettings'

const api = createChatApi()
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

const SpeechSpeed = () => {
  const id = useId()
  const request = useRef(null)
  const [speed, setSpeed] = useState(1)
  const [loaded, setLoaded] = useState(false)
  const [pending, setPending] = useState(true)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('Loading speed…')

  const update = async value => {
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
      setSpeed(Number.isFinite(savedSpeed) && savedSpeed >= 0.5 && savedSpeed <= 2 ? savedSpeed : 1)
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

  const speeds = SPEEDS.includes(speed) ? SPEEDS : [...SPEEDS, speed].sort((left, right) => left - right)

  return (
    <div className="speech-speed column" aria-busy={pending}>
      <label className="speech-speed__control row" htmlFor={id}>
        <span>GPT read-aloud speed</span>
        <select id={id} value={speed} disabled={pending || !loaded} onChange={event => update(Number(event.target.value))} aria-describedby={`${id}-status ${id}-error`}>
          {speeds.map(value => <option key={value} value={value}>{value}×</option>)}
        </select>
      </label>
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
