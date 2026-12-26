import api from '../api'

const BASE_URL = import.meta.env.BASE_URL
let workerRequest = null

const notificationUnavailableReason = () => {
  if (!window.isSecureContext) return 'Open Harness over HTTPS to enable notifications.'
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone
  if (ios && !standalone) return 'On iPhone or iPad, add Harness to your Home Screen, then open it there (iOS 16.4 or later).'
  if (!('Notification' in window)) return 'This browser does not support notifications.'
  return ''
}

export const pushUnavailableReason = () => notificationUnavailableReason() ||
  (!('serviceWorker' in navigator) || !('PushManager' in window) ? 'This browser does not support push notifications.' : '')

export const registerPushWorker = () => {
  if (!workerRequest) {
    workerRequest = navigator.serviceWorker.register(`${BASE_URL}push-worker.js`, { scope: BASE_URL, updateViaCache: 'none' })
      .then(async registration => {
        if (registration.active) return registration
        const worker = registration.installing || registration.waiting
        if (!worker) throw new Error('Notification worker is unavailable. Reload and try again.')
        await new Promise((resolve, reject) => {
          const finish = error => {
            clearTimeout(timer)
            worker.removeEventListener('statechange', changed)
            if (error) reject(error)
            else resolve()
          }
          const changed = () => {
            if (worker.state === 'activated') finish()
            else if (worker.state === 'redundant') finish(new Error('Notification worker could not start.'))
          }
          const timer = setTimeout(() => finish(new Error('Notification worker timed out. Reload and try again.')), 15000)
          worker.addEventListener('statechange', changed)
          changed()
        })
        return registration
      })
      .catch(error => {
        workerRequest = null
        throw error
      })
  }
  return workerRequest
}

export const applicationServerKey = value => {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4)
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0))
}

export const keyMatches = (subscription, publicKey) => {
  const actual = subscription?.options?.applicationServerKey
  if (!actual) return false
  const expected = applicationServerKey(publicKey)
  const bytes = new Uint8Array(actual)
  return bytes.length === expected.length && bytes.every((byte, index) => byte === expected[index])
}

export const refreshPushSubscription = async client => {
  if (pushUnavailableReason()) return
  const registration = await registerPushWorker()
  const subscription = await registration.pushManager.getSubscription()
  if (!subscription) return
  if (Notification.permission !== 'granted') {
    await client.deletePushSubscription(subscription.endpoint)
    return
  }
  const status = await client.getPushSubscription(subscription.endpoint)
  if (!status.enabled) return
  const config = await client.getPushConfig()
  if (keyMatches(subscription, config.publicKey)) {
    await client.savePushSubscription(subscription.toJSON(), config.machine, { refreshOnly: true })
  }
}

export const enableCompletionPush = async sessionId => {
  const unavailable = notificationUnavailableReason()
  if (unavailable) throw new Error(unavailable)
  // Ask inside the arm click, before doing any network work.
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
  if (permission !== 'granted') throw new Error('Allow notifications in browser settings, then try again.')
  // A browser can display local notifications even if its push service is offline.
  if (pushUnavailableReason()) return null
  const [registration, config] = await Promise.all([registerPushWorker().catch(() => null), api.getPushConfig(sessionId)])
  if (!registration?.pushManager) return null
  let subscription
  try {
    subscription = await registration.pushManager.getSubscription()
  } catch {
    return null
  }
  if (subscription && !keyMatches(subscription, config.publicKey)) {
    // One service-worker scope has one push subscription. Do not silently
    // replace another server's key and break its already-armed requests.
    throw new Error('This browser is subscribed to another server key. Open this server directly to enable its notifications.')
  }
  const created = !subscription
  if (!subscription) {
    const key = applicationServerKey(config.publicKey)
    try {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: key,
      })
    } catch (error) {
      if (Notification.permission !== 'granted') throw error
      return null
    }
  }
  try {
    await api.savePushSubscription(subscription.toJSON(), config.machine, { sessionId })
    return subscription.endpoint
  } catch (error) {
    if (created) await subscription.unsubscribe().catch(() => {})
    throw error
  }
}
