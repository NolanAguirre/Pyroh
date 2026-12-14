const RECEIPT_AGE = 2 * 24 * 60 * 60 * 1000

const openReceipts = () => new Promise((resolve, reject) => {
  const request = indexedDB.open('harness-push-receipts', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('received', { keyPath: 'id' })
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

// A transaction serializes concurrent push events and survives worker restarts.
const claimNotification = async id => {
  const db = await openReceipts()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('received', 'readwrite')
      const store = transaction.objectStore('received')
      const request = store.get(id)
      let claimed = false
      request.onsuccess = () => {
        if (request.result) return
        claimed = true
        store.put({ id, at: Date.now() })
      }
      const cursor = store.openCursor()
      cursor.onsuccess = () => {
        const entry = cursor.result
        if (!entry) return
        if (entry.value.at < Date.now() - RECEIPT_AGE) entry.delete()
        entry.continue()
      }
      transaction.oncomplete = () => resolve(claimed)
      transaction.onabort = () => reject(transaction.error || new Error('Notification receipt unavailable'))
      transaction.onerror = () => reject(transaction.error)
    })
  } finally { db.close() }
}

const releaseNotification = async id => {
  const db = await openReceipts()
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('received', 'readwrite')
      transaction.objectStore('received').delete(id)
      transaction.oncomplete = resolve
      transaction.onabort = () => reject(transaction.error)
      transaction.onerror = () => reject(transaction.error)
    })
  } finally { db.close() }
}

const sessionUrl = data => {
  const url = new URL(self.registration.scope)
  const tag = value => data.machine ? `${value}@${data.machine}` : value
  url.searchParams.set('session', tag(data.sessionId))
  if (data.workspaceId) url.searchParams.set('workspace', tag(data.workspaceId))
  return url.href
}

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    let data
    try { data = event.data?.json() } catch { return }
    if (!data || data.type !== 'task-completion' || !/^[a-f0-9]{64}$/.test(data.id) || typeof data.sessionId !== 'string' ||
        !Number.isFinite(data.expiresAt) || data.expiresAt <= Date.now()) return
    if (!(await claimNotification(data.id))) return
    try {
      await self.registration.showNotification(data.title || 'Task finished', {
        body: data.body || 'Your task update is ready in Brief.',
        icon: new URL('icons/harness-192.png', self.registration.scope).href,
        badge: new URL('icons/harness-badge.png', self.registration.scope).href,
        tag: `harness-completion-${data.id}`,
        renotify: false,
        data: { url: sessionUrl(data) },
      })
    } catch (error) {
      await releaseNotification(data.id)
      throw error
    }
  })())
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil((async () => {
    const scope = new URL(self.registration.scope)
    const url = new URL(event.notification.data?.url || scope.href, scope)
    if (url.origin !== scope.origin || url.pathname !== scope.pathname) return
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const exact = windows.find(client => client.url === url.href)
    if (exact) {
      await exact.focus()
      return
    }
    // Let the SPA navigate normally so unsaved drafts retain their existing guards.
    const existing = windows.find(client => {
      const current = new URL(client.url)
      return current.origin === scope.origin && current.pathname === scope.pathname
    })
    if (existing) {
      await existing.focus()
      existing.postMessage({ type: 'harness-open-session', url: url.href })
      return
    }
    await self.clients.openWindow(url.href)
  })())
})
