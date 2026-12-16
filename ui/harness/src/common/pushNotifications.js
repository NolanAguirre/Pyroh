import api from '../api'

const BASE_URL = import.meta.env.BASE_URL
let workerRequest = null

export const pushUnavailableReason = () => {
  if (!window.isSecureContext) return 'Open Harness over HTTPS to enable notifications.'
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone
  if (ios && !standalone) return 'On iPhone or iPad, add Harness to your Home Screen, then open it there (iOS 16.4 or later).'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return 'This browser does not support push notifications.'
  }
  return ''
}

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
  const unavailable = pushUnavailableReason()
  if (unavailable) throw new Error(unavailable)
  // Ask inside the arm click, before doing any network work.
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') throw new Error('Allow notifications in browser settings, then try again.')
  const [registration, config] = await Promise.all([registerPushWorker(), api.getPushConfig(sessionId)])
  let subscription = await registration.pushManager.getSubscription()
  if (subscription && !keyMatches(subscription, config.publicKey)) {
    // One service-worker scope has one push subscription. Do not silently
    // replace another server's key and break its already-armed requests.
    throw new Error('This browser is subscribed to another server key. Open this server directly to enable its notifications.')
  }
  let created = false
  try {
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: applicationServerKey(config.publicKey),
      })
      created = true
    }
    await api.savePushSubscription(subscription.toJSON(), config.machine, { sessionId })
    return subscription.endpoint
  } catch (error) {
    if (created) await subscription.unsubscribe().catch(() => {})
    throw error
  }
}
