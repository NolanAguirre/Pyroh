import { useEffect, useRef, useState } from 'react'
import { Button, CheckboxDisplay } from 'component-library'
import api from '../../api'
import { enableCompletionPush } from '../../common/pushNotifications'
import { localCompletionClientId, watchLocalCompletion } from '../../common/localCompletion'
import { completionSpeechClient, enableCompletionSpeech } from '../../common/completionSpeech'
import './CompletionNotification.css'

const deliveryOption = request => request.delivery === 'local' ? 'browser' : request.delivery
const deliveryStatus = event => {
  if (event.deliveryStatus === 'spoken') return 'Spoken update played.'
  if (event.deliveryStatus === 'sent') return 'Sent to your browser.'
  if (event.deliveryStatus === 'queued') return 'Delivery pending.'
  if (event.deliveryStatus === 'claimed') {
    return event.delivery === 'speech' ? 'Preparing spoken update.' : 'Sending browser notification.'
  }
  return ''
}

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
          if (next.request) setDelivery(deliveryOption(next.request))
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
      if (enabled && nextDelivery === 'browser') {
        const endpoint = await enableCompletionPush(session.id)
        if (endpoint) body.endpoint = endpoint
        else Object.assign(body, { delivery: 'local', clientId: localCompletionClientId })
      }
      if (enabled && nextDelivery === 'speech') body.clientId = await enableCompletionSpeech()
      setState(await api.saveCompletionNotification(session.id, body))
      if (body.delivery === 'local') watchLocalCompletion(session.id)
      setConfiguring(false)
    } catch (err) {
      if (state?.request) {
        setDelivery(deliveryOption(state.request))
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
  const local = request?.delivery === 'local'
  const ownLocal = local && request.clientId === localCompletionClientId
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
      {local ? <div className="row">
        <span className="hint" role="status">{ownLocal
          ? 'Push is unavailable. Keep this tab open to get the browser notification. You can switch sessions.'
          : 'Another tab is set to show this notification. If you closed it, enable notifications here.'}</span>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => save(true, 'browser')}>
          {ownLocal ? 'Retry push' : 'Enable here'}
        </Button>
      </div> : <span className="hint">{delivery === 'browser'
        ? 'Includes the outcome and session name. Push may work with Harness closed, if your browser allows it.'
        : 'Reads the outcome aloud across tabs and apps. Keep the tab that enabled it open and allow site audio. No microphone needed.'}</span>}
      </>}
      {request && <span className="hint" role="status">{request.status === 'summarizing' ? 'Preparing the completion update…' : 'Notification armed for this task or its next run.'}</span>}
      {request?.delivery === 'speech' && !ownSpeech && <div className="row">
        <span className="hint">Speech belongs to another tab. If it closed or reloaded, enable speech here.</span>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => save(true)}>Enable speech here</Button>
      </div>}
      {!request && latest && <span className="hint" role="status">Update saved in Brief. {deliveryStatus(latest)}</span>}
      {(error || request?.error || latest?.deliveryError || latest?.summaryError) && <span className="hint hint--error" role="alert">{error || request?.error || latest?.deliveryError || latest?.summaryError}</span>}
      {configuring && error && !request && <div className="row">
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => save(true)}>Retry notification</Button>
      </div>}
    </div>
  )
}

export default CompletionNotification
