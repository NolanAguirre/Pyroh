import { useEffect, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import { useWorkspaceApi } from '../common/workspaceApi'
import { uiSettingsLabels } from '../common/uiSettingsLabels'
import { applicationServerKey, keyMatches, pushUnavailableReason, registerPushWorker } from '../common/pushNotifications'

const PushNotificationSettings = ({ devId }) => {
  const api = useWorkspaceApi()
  const [device, setDevice] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const active = useRef(false)
  const unavailable = pushUnavailableReason()
  const denied = 'Notification' in window && Notification.permission === 'denied'

  useEffect(() => {
    if (unavailable) return
    let cancelled = false
    setDevice(null)
    setError('')
    Promise.all([registerPushWorker(), api.getPushConfig()])
      .then(async ([registration, config]) => {
        const subscription = await registration.pushManager.getSubscription()
        const status = subscription ? await api.getPushSubscription(subscription.endpoint) : { enabled: false }
        if (!cancelled) setDevice({ registration, config, subscription, enabled: status.enabled })
      })
      .catch(err => { if (!cancelled) setError(err.message || 'Could not load notification settings.') })
    return () => { cancelled = true }
  }, [unavailable, reload])

  const enable = async () => {
    if (!device || active.current) return
    active.current = true
    setBusy(true)
    setError('')
    let subscription = device.subscription
    let created = false
    try {
      // Keep the permission request in the user's click, before any network work.
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') throw new Error('Notifications were not allowed. You can change this in browser settings.')
      if (subscription && !keyMatches(subscription, device.config.publicKey)) {
        await api.deletePushSubscription(subscription.endpoint)
        if (!(await subscription.unsubscribe())) throw new Error('Could not replace the old subscription. Reload and try again.')
        subscription = null
      }
      if (!subscription) {
        try {
          subscription = await device.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: applicationServerKey(device.config.publicKey),
          })
        } catch (err) {
          if (Notification.permission !== 'granted') throw err
          throw new Error('Could not connect to the browser push service. You can still turn on “Notify after completion” in a session and keep that tab open.')
        }
        created = true
      }
      await api.savePushSubscription(subscription.toJSON(), device.config.machine)
      setDevice(current => ({ ...current, subscription, enabled: true }))
    } catch (err) {
      if (created) await subscription.unsubscribe().catch(() => {})
      setDevice(current => ({ ...current, subscription: created ? null : subscription, enabled: false }))
      setError(err.message || 'Could not enable notifications.')
    } finally {
      active.current = false
      setBusy(false)
    }
  }

  const disable = async () => {
    if (!device?.subscription || active.current) return
    active.current = true
    setBusy(true)
    setError('')
    try {
      await api.deletePushSubscription(device.subscription.endpoint)
      setDevice(current => ({ ...current, enabled: false }))
      if (!(await device.subscription.unsubscribe())) throw new Error('Alerts are disabled. Reload to clear the browser subscription.')
      setDevice(current => ({ ...current, subscription: null }))
    } catch (err) {
      setError(err.message || 'Could not disable notifications.')
    } finally {
      active.current = false
      setBusy(false)
    }
  }

  const enabled = Boolean(device?.enabled && !denied && keyMatches(device.subscription, device.config.publicKey))
  const statusText = busy ? 'Saving…' : enabled ? 'Enabled for this browser.' : device ? 'Disabled for this browser.' : 'Loading…'
  const statusTone = enabled ? 'active' : denied ? 'warn' : 'neutral'

  return (
    <DevScope id={devId} state={{ enabled, denied, busy, unavailable: Boolean(unavailable), error: Boolean(error) }}>
      <div className="general-settings__row row push-notifications">
        <div className="general-settings__copy column">
          <div className="general-settings__title-row row">
            <span className="general-settings__label">{uiSettingsLabels.notifications}</span>
            {!unavailable && (
              <span className={`general-settings__badge general-settings__badge--${statusTone}`} role="status">
                {statusText}
              </span>
            )}
          </div>
          <span className="hint">Allows alerts for sessions where you choose “Notify after completion”. Alerts include the session name and a short outcome. Push may work while Harness is closed.</span>
          {unavailable && <span className="hint">{unavailable}</span>}
          {!unavailable && denied && <span className="hint hint--warn">Notifications are blocked. Allow them in browser or system settings, then reload.</span>}
          {!unavailable && device?.enabled && !enabled && !denied && <span className="hint hint--warn">The server key changed. Disable notifications, then enable them again.</span>}
          {error && <span className="hint hint--error" role="alert">{error}</span>}
        </div>
        {!unavailable && (
          <div className="general-settings__control general-settings__actions row">
            <Button devId="exwz5yb" type="button" variant={device?.enabled ? 'secondary' : 'primary'} size="sm" disabled={busy || !device || (!device.enabled && denied)} onClick={device?.enabled ? disable : enable}>
              {device?.enabled ? 'Disable notifications' : 'Enable notifications'}
            </Button>
            {error && <Button devId="eq4uepy" type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setReload(value => value + 1)}>Reload settings</Button>}
          </div>
        )}
      </div>
    </DevScope>
  )
}

export default PushNotificationSettings
