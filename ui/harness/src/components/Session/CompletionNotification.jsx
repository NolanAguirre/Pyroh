import { useEffect, useRef, useState } from 'react'
import { Button, CheckboxDisplay } from 'component-library'
import api from '../../api'
import { enableCompletionPush } from '../../common/pushNotifications'
import { completionSpeechClient, enableCompletionSpeech } from '../../common/completionSpeech'
import './CompletionNotification.css'

const CompletionNotification = ({ session }) => {
  const [state, setState] = useState(null)
  const [delivery, setDelivery] = useState('browser')
  const [configuring, setConfiguring] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const saving = useRef(false)
  const version = useRef(0)

  useEffect(() => {
    let cancelled = false
    let timer
    const read = async () => {
      const revision = version.current
      try {
        const next = await api.getCompletionNotification(session.id)
        if (!cancelled && !saving.current && revision === version.current) {
          setState(next)
          if (next.request) setDelivery(next.request.delivery)
        }
      } catch (err) {
        if (!cancelled) setError(err.message || 'Could not load completion notification settings.')
      } finally {
        if (!cancelled) timer = setTimeout(read, 5000)
      }
    }
    read()
    return () => { cancelled = true
      clearTimeout(timer)
    }
  }, [session.id])

  const save = async (enabled, nextDelivery = delivery) => {
    if (saving.current) return
    saving.current = true
    version.current += 1
    setBusy(true)
    setError('')
    setConfiguring(enabled)
    setDelivery(nextDelivery)
    try {
      const body = { enabled, delivery: nextDelivery }
      if (enabled && nextDelivery === 'browser') body.endpoint = await enableCompletionPush(session.id)
      if (enabled && nextDelivery === 'speech') body.clientId = await enableCompletionSpeech()
      setState(await api.saveCompletionNotification(session.id, body))
      setConfiguring(false)
    } catch (err) {
      if (state?.request) {
        setDelivery(state.request.delivery)
        setConfiguring(false)
      }
      setError(err.message || 'Could not save completion notification settings.')
    } finally {
      saving.current = false
      version.current += 1
      setBusy(false)
    }
  }

  const request = state?.request
  const latest = state?.latest
  const checked = Boolean(request) || configuring
  const speechClient = completionSpeechClient()
  const ownSpeech = request?.clientId === speechClient.clientId && speechClient.enabled
  return (
    <div className="completion-notification column">
      <div className="completion-notification__controls row">
        <CheckboxDisplay
          id={`completion-notification-${session.id}`}
          label="Notify after completion"
          checked={checked}
          disabled={busy || !state}
          toggle={() => save(!checked)}
          title="Get one update after this task and all child tasks finish"
        />
        {checked && <label className="completion-notification__delivery row">
          <span>Delivery</span>
          <select value={delivery} disabled={busy} onChange={event => save(true, event.target.value)}>
            <option value="browser">Browser notification</option>
            <option value="speech">Spoken update</option>
          </select>
        </label>}
      </div>
      {checked && <>
      <span className="hint">One update after this task and all child tasks finish, also saved in Brief. Resets afterward.</span>
      <span className="hint">{delivery === 'browser'
        ? 'Includes the outcome and session name. Push may work with Harness closed, if your browser allows it.'
        : 'Reads the outcome aloud across tabs and apps. Keep the tab that enabled it open and allow site audio. No microphone needed.'}</span>
      </>}
      {request && <span className="hint" role="status">{request.status === 'summarizing' ? 'Preparing the completion update…' : 'Notification armed for this task or its next run.'}</span>}
      {request?.delivery === 'speech' && !ownSpeech && <div className="row">
        <span className="hint">Speech belongs to another tab. If it closed or reloaded, enable speech here.</span>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => save(true)}>Enable speech here</Button>
      </div>}
      {!request && latest && <span className="hint" role="status">Update saved in Brief. {latest.deliveryStatus === 'spoken' ? 'Spoken update played.' : latest.deliveryStatus === 'sent' ? 'Sent to your browser.' : latest.deliveryStatus === 'queued' ? 'Delivery pending.' : latest.deliveryStatus === 'claimed' ? 'Preparing spoken update.' : ''}</span>}
      {(error || request?.error || latest?.deliveryError || latest?.summaryError) && <span className="hint hint--error" role="alert">{error || request?.error || latest?.deliveryError || latest?.summaryError}</span>}
      {configuring && error && !request && <div className="row">
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => save(true)}>Retry notification</Button>
      </div>}
    </div>
  )
}

export default CompletionNotification
