const crypto = require('crypto')
const webPush = require('web-push')
const config = require('../config')
const metadata = require('./metadata')
const completions = require('./completionNotifications')
const { MAX_AGE } = completions
const { endpointId, validateEndpoint, validateSubscription } = require('./pushSubscriptions')

const HARNESS_PUSH_SUBJECT = process.env.HARNESS_PUSH_SUBJECT
const MAX_DEVICES = 100
const MAX_DELIVERIES = 10000
const MAX_ATTEMPTS = 5
const DEVICE_AGE = 180 * 24 * 60 * 60 * 1000
const read = writeDir => metadata.readSection('pushNotifications', { writeDir })
const update = (writeDir, change) => metadata.updateSection('pushNotifications', state => {
  state.subscriptions ||= {}
  state.deliveries ||= {}
  change(state)
  return state
}, { writeDir })

const getConfig = writeDir => {
  let state = read(writeDir)
  if (!state.vapid) state = update(writeDir, current => {
    current.vapid ||= webPush.generateVAPIDKeys()
  })
  return { publicKey: state.vapid.publicKey }
}

const prune = (state, now) => {
  for (const [id, device] of Object.entries(state.subscriptions)) {
    if (device.updatedAt < now - DEVICE_AGE ||
        (device.subscription.expirationTime && device.subscription.expirationTime <= now)) {
      delete state.subscriptions[id]
    }
  }
  for (const [id, delivery] of Object.entries(state.deliveries)) {
    if (!state.subscriptions[delivery.deviceId] || delivery.event.at < now - MAX_AGE * 2) {
      delete state.deliveries[id]
    }
  }
}

const saveSubscription = (body, writeDir) => {
  const subscription = validateSubscription(body?.subscription)
  const machine = body.machine ?? null
  if (machine !== null && (typeof machine !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(machine))) {
    throw Object.assign(new Error('Invalid machine'), { status: 400 })
  }
  getConfig(writeDir)
  let enabled = false
  update(writeDir, state => {
    const now = Date.now()
    prune(state, now)
    const id = endpointId(subscription.endpoint)
    const previous = state.subscriptions[id]
    // A delayed page-load refresh must not undo a device's explicit disable.
    if (body.refreshOnly === true && !previous) return
    if (!previous && Object.keys(state.subscriptions).length >= MAX_DEVICES) {
      throw Object.assign(new Error('Too many notification devices'), { status: 409 })
    }
    state.subscriptions[id] = { subscription, machine, createdAt: previous?.createdAt || now, updatedAt: now }
    enabled = true
  })
  return { enabled }
}

const getSubscription = (endpoint, writeDir) => {
  const device = read(writeDir).subscriptions?.[endpointId(validateEndpoint(endpoint))]
  return { enabled: Boolean(device && device.updatedAt > Date.now() - DEVICE_AGE &&
    (!device.subscription.expirationTime || device.subscription.expirationTime > Date.now())) }
}

const deleteSubscription = (endpoint, writeDir) => {
  const id = endpointId(validateEndpoint(endpoint))
  update(writeDir, state => {
    delete state.subscriptions[id]
    prune(state, Date.now())
  })
  return { enabled: false }
}

const subject = () => {
  if (HARNESS_PUSH_SUBJECT) return HARNESS_PUSH_SUBJECT
  const url = new URL(config.publicUrl)
  return url.protocol === 'https:' && url.hostname !== 'localhost' ? url.origin : 'mailto:harness@localhost'
}

const retryDelay = (error, attempts) => {
  const header = error?.headers?.['retry-after']
  const requested = /^\d+$/.test(String(header)) ? Number(header) * 1000 : Date.parse(header) - Date.now()
  return Math.min(60 * 60 * 1000, Math.max(30000 * 2 ** (attempts - 1), Number.isFinite(requested) ? requested : 0))
}

const deliver = async (job, writeDir) => {
  // Re-read after claiming so a device disabled while queuing is not sent work.
  const state = read(writeDir)
  const device = state.subscriptions?.[job.deviceId]
  if (!device || state.deliveries?.[job.id]?.claim !== job.claim) return
  let error = null
  try {
    const subscription = validateSubscription(device.subscription)
    await webPush.sendNotification(subscription, JSON.stringify({
      type: 'task-completion',
      id: job.event.id,
      title: job.event.name,
      body: job.event.text,
      sessionId: job.event.sessionId,
      workspaceId: job.event.workspaceId,
      machine: device.machine,
      expiresAt: job.event.at + MAX_AGE,
    }), {
      vapidDetails: { ...state.vapid, subject: subject() },
      TTL: Math.max(0, Math.floor((job.event.at + MAX_AGE - Date.now()) / 1000)),
      timeout: 10000,
      urgency: 'normal',
      topic: job.event.id.slice(0, 32),
    })
  } catch (err) { error = err }
  update(writeDir, current => {
    const delivery = current.deliveries[job.id]
    if (!delivery || delivery.claim !== job.claim) return
    const status = error?.statusCode || error?.status
    if ([404, 410].includes(status)) {
      // Do not remove a newer registration that replaced this device in flight.
      if (current.subscriptions[job.deviceId]?.updatedAt === device.updatedAt) delete current.subscriptions[job.deviceId]
      prune(current, Date.now())
      return
    }
    const retry = error && (!status || status >= 500 || [408, 429].includes(status))
    delivery.done = !retry || delivery.attempts >= MAX_ATTEMPTS
    delivery.claim = null
    delivery.nextAt = Date.now() + retryDelay(error, delivery.attempts)
    // Never persist provider response bodies: they can contain endpoint secrets.
    delivery.lastStatus = error ? status || 'network' : 'sent'
  })
  const result = read(writeDir).deliveries?.[job.id]
  completions.update(current => {
    const event = current.events[job.event.completionId]
    if (!event) return
    event.deliveryStatus = !error ? 'sent' : !result || result.done ? 'failed' : 'retrying'
    event.deliveryError = error ? 'Browser delivery failed. Check notification permissions and read the update in Brief.' : null
  })
}

const pump = async (writeDir, retryAt = () => {}) => {
  const now = Date.now()
  const events = Object.values(completions.read().events || {})
    .filter(event => event.delivery === 'browser' && event.publishedAt && event.at > now - MAX_AGE)
    .map(event => ({ ...event, id: event.pushId, completionId: event.id }))
  const jobs = []
  update(writeDir, state => {
    prune(state, now)
    let count = Object.keys(state.deliveries).length
    for (const event of events) {
      for (const [deviceId, device] of Object.entries(state.subscriptions)) {
        if (deviceId !== event.deviceId || device.createdAt >= event.at) continue
        const id = `${event.id}:${deviceId}`
        if (!state.deliveries[id] && count < MAX_DELIVERIES) {
          state.deliveries[id] = { id, event, deviceId, attempts: 0, nextAt: now, done: false }
          count += 1
        }
      }
    }
    for (const delivery of Object.values(state.deliveries)) {
      // Never replay legacy device-wide idle alerts after this upgrade.
      if (!delivery.event.completionId) {
        delivery.done = true
        continue
      }
      if (delivery.done || delivery.nextAt > now) continue
      if (delivery.event.at <= now - MAX_AGE || delivery.attempts >= MAX_ATTEMPTS) {
        delivery.done = true
        continue
      }
      if (jobs.length >= 8) break
      delivery.attempts += 1
      delivery.claim = crypto.randomUUID()
      delivery.nextAt = now + 60000
      jobs.push({ ...delivery })
    }
  })
  const subscriptions = read(writeDir).subscriptions || {}
  completions.update(state => {
    for (const event of Object.values(state.events)) {
      if (event.delivery !== 'browser' || !['queued', 'retrying'].includes(event.deliveryStatus)) continue
      if (!subscriptions[event.deviceId] || event.at <= now - MAX_AGE) {
        event.deliveryStatus = 'failed'
        event.deliveryError = 'Browser notifications are unavailable or expired. Read the update in Brief.'
      }
    }
  })
  const results = await Promise.allSettled(jobs.map(job => deliver(job, writeDir)))
  for (const delivery of Object.values(read(writeDir).deliveries || {})) {
    if (!delivery.done) retryAt(delivery.nextAt)
  }
  if (results.some(result => result.status === 'rejected')) {
    process.stderr.write('push notifications: delivery state unavailable, pending work will retry\n')
  }
}

module.exports = { getConfig, saveSubscription, getSubscription, deleteSubscription, pump }
