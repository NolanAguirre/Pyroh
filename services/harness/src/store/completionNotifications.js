const crypto = require('crypto')
const config = require('../config')
const metadata = require('./metadata')
const sessions = require('./sessionStore')
const { endpointId, validateEndpoint } = require('./pushSubscriptions')

const MAX_AGE = 24 * 60 * 60 * 1000
const SPEECH_AGE = 2 * 60 * 1000
const read = () => metadata.readSection('completionNotifications', { writeDir: config.writeDir, initialize: false })
const update = change => metadata.updateSection('completionNotifications', state => {
  state.requests ||= {}
  state.events ||= {}
  return change(state) === metadata.UNCHANGED ? metadata.UNCHANGED : state
}, { writeDir: config.writeDir })
const bad = message => Object.assign(new Error(message), { status: 400 })
const client = (delivery, value) => {
  if (delivery === 'local') {
    if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
      throw bad('Invalid local notification client')
    }
    return value.toLowerCase()
  }
  if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/i.test(value)) throw bad('Invalid audio client')
  return value
}
const get = sessionId => {
  const state = read()
  const latest = Object.values(state.events || {}).filter(event => event.sessionId === sessionId).at(-1)
  return { request: state.requests?.[sessionId] || null, latest: latest || null }
}

const configure = (sessionId, body) => {
  const source = sessions.loadSession(sessionId, config.writeDir)
  if (!source || source.internalRole) throw bad('Choose a task session')
  if (typeof body?.enabled !== 'boolean') throw bad('enabled must be a boolean')
  if (!body.enabled) {
    update(state => { delete state.requests[sessionId] })
    return get(sessionId)
  }
  if (!['browser', 'speech', 'local'].includes(body.delivery)) throw bad('Choose a completion notification delivery method')
  if (body.delivery === 'local' && body.endpoint != null) throw bad('Local notifications do not use a push endpoint')
  let deviceId = null
  if (body.delivery === 'browser') {
    const endpoint = validateEndpoint(body.endpoint)
    if (!require('./pushNotifications').getSubscription(endpoint, config.writeDir).enabled) {
      throw bad('Enable browser notifications before requesting an alert')
    }
    deviceId = endpointId(endpoint)
  }
  const clientId = body.delivery === 'browser' ? null : client(body.delivery, body.clientId)
  const runs = sessions.listRuns(sessionId, config.writeDir)
  const latest = runs.at(-1)
  // An idle parent may still own silent descendants. Such work belongs to
  // this request, whereas an already settled task must never be replayed.
  const active = require('../harness/completionNotifications').hasWork(sessionId)
  update(state => {
    state.requests[sessionId] ||= {
      id: crypto.randomUUID(), sessionId, delivery: body.delivery, deviceId, clientId,
      createdAt: Date.now(), baselineRunId: active ? null : latest?.id || null,
      status: 'waiting', error: null,
    }
    // Changing delivery must preserve the task already being watched,
    // including a summary that is still in flight after the task ended.
    Object.assign(state.requests[sessionId], { delivery: body.delivery, deviceId, clientId })
  })
  require('../harness/agentEvents').notifyWork('completions', config.writeDir)
  return get(sessionId)
}

const expiresAt = event => {
  if (!['queued', 'claimed'].includes(event.deliveryStatus)) return null
  if (event.delivery === 'speech') return event.at + SPEECH_AGE
  if (event.delivery === 'local') return event.at + MAX_AGE
  return null
}

const expire = (event, now) => {
  const deadline = expiresAt(event)
  if (deadline === null || now <= deadline) return false
  event.deliveryError = event.delivery === 'speech'
    ? 'Speech was not confirmed. Read this update in Brief.'
    : event.deliveryStatus === 'queued'
      ? 'The browser did not collect this notification in time. Read this update in Brief.'
      : 'The browser did not confirm this notification. Read this update in Brief.'
  event.deliveryStatus = 'missed'
  return true
}

const claim = (delivery, body) => {
  const clientId = client(delivery, body?.clientId)
  const matches = item => item.delivery === delivery && item.clientId === clientId
  const queued = event => matches(event) && event.deliveryStatus === 'queued'
  const ready = event => queued(event) && (delivery === 'speech' || event.publishedAt)
  const events = []
  let state = read()
  // Idle polls skip the file lock. Recheck under lock in case another tab won.
  if (Object.values(state.events || {}).some(ready)) {
    state = update(current => {
      const now = Date.now()
      let changed = false
      for (const event of Object.values(current.events)) {
        if (!ready(event)) continue
        if (expire(event, now)) {
          if (delivery === 'speech') event.deliveryError = 'The app was unavailable for speech. Read this update in Brief.'
          changed = true
          continue
        }
        // A lost response must not replay work in another tab or after reload.
        event.deliveryStatus = 'claimed'
        event.claimedAt = now
        events.push({ ...event })
        break
      }
      if (!changed && !events.length) return metadata.UNCHANGED
    })
  }
  if (delivery === 'speech') return { events }
  // A queued event still needs polling while Brief publication is in flight.
  const pending = Object.values(state.requests || {}).some(matches) || Object.values(state.events || {}).some(queued)
  return { events, pending }
}

const finish = (delivery, id, body) => {
  const clientId = client(delivery, body?.clientId)
  const success = delivery === 'speech' ? 'spoken' : 'sent'
  if (![success, 'failed'].includes(body.status)) throw bad(`Invalid ${delivery} result`)
  let saved = false
  update(state => {
    const event = state.events[id]
    if (!event || event.delivery !== delivery || event.clientId !== clientId || event.deliveryStatus !== 'claimed') {
      return metadata.UNCHANGED
    }
    if (delivery === 'local' && expire(event, Date.now())) return
    event.deliveryStatus = body.status
    event.deliveryError = body.status === success ? null : delivery === 'speech'
      ? 'Audio could not play. Allow site audio and read this update in Brief.'
      : 'The browser could not show this notification. Check notification permissions and read this update in Brief.'
    saved = true
  })
  return { saved: delivery === 'speech' || saved }
}

const claimSpeech = body => claim('speech', body)
const claimLocal = body => claim('local', body)
const finishSpeech = (id, body) => finish('speech', id, body)
const finishLocal = (id, body) => finish('local', id, body)

module.exports = {
  read, update, get, configure, claimSpeech, finishSpeech, claimLocal, finishLocal,
  expiresAt, expire, MAX_AGE, SPEECH_AGE,
}
