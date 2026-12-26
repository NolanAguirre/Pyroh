import { randomUUID } from 'component-library'
import api from '../api'
import { urlWithSelection } from '../appUrl'
import { registerPushWorker } from './pushNotifications'
import { splitId, tagId } from './serviceRoutes'

const STORAGE_KEY = 'harness.localCompletion'
const restore = () => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY))
    if (saved?.clientId && Array.isArray(saved.machines)) return saved
  } catch { /* Storage may be disabled. */ }
  return { clientId: randomUUID(), machines: [] }
}

const { clientId, machines } = restore()
export const localCompletionClientId = clientId
const watches = new Map()
const persist = () => {
  try {
    if (watches.size) sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ clientId, machines: [...watches.keys()] }))
    else sessionStorage.removeItem(STORAGE_KEY)
  } catch { /* Keep watching in memory for this page. */ }
}

const show = async (machine, event) => {
  if (Notification.permission !== 'granted') throw new Error('Notifications are blocked.')
  const url = urlWithSelection(new URL(window.location.pathname, window.location.origin),
    tagId(event.workspaceId, machine), tagId(event.sessionId, machine)).href
  const options = {
    body: event.text,
    icon: new URL('icons/harness-192.png', url).href,
    tag: `harness-completion-${event.pushId}`,
    data: { url },
  }
  if ('serviceWorker' in navigator) {
    try {
      const registration = await registerPushWorker()
      await registration.showNotification(event.name, options)
      return
    } catch { /* Desktop browsers can also display notifications directly. */ }
  }
  const notification = new Notification(event.name, options)
  notification.onclick = () => {
    notification.close()
    window.focus()
    window.dispatchEvent(new CustomEvent('harness:open-completion', { detail: url }))
  }
}

const poll = async (machine, watch) => {
  const revision = watch.revision
  let delay = 5000
  try {
    const { events, pending } = await api.claimLocalCompletion(machine, clientId)
    for (const event of events) {
      let status = 'sent'
      try { await show(machine, event) } catch { status = 'failed' }
      window.dispatchEvent(new Event('harness:completion-delivered'))
      await api.finishLocalCompletion(machine, event.id, clientId, status)
    }
    // A new request may have been armed while this claim was in flight.
    if (!pending && revision === watch.revision) {
      watches.delete(machine)
      persist()
      return
    }
  } catch {
    delay = 15000
  }
  setTimeout(() => poll(machine, watch), delay)
}

const watchMachine = machine => {
  const current = watches.get(machine)
  if (current) {
    current.revision += 1
    return
  }
  const watch = { revision: 0 }
  watches.set(machine, watch)
  persist()
  poll(machine, watch)
}

export const watchLocalCompletion = sessionId => watchMachine(splitId(sessionId).machine)
export const resumeLocalCompletions = () => machines.forEach(watchMachine)
