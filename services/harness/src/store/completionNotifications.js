const crypto = require('crypto')
const config = require('../config')
const metadata = require('./metadata')
const sessions = require('./sessionStore')
const { endpointId, validateEndpoint } = require('./pushSubscriptions')

const MAX_AGE = 24 * 60 * 60 * 1000
const SPEECH_AGE = 2 * 60 * 1000
const read = () => metadata.readSection('completionNotifications', { writeDir: config.writeDir })
const update = change => metadata.updateSection('completionNotifications', state => {
  state.requests ||= {}
  state.events ||= {}
  change(state)
  return state
}, { writeDir: config.writeDir })
const bad = message => Object.assign(new Error(message), { status: 400 })
const client = value => {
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
  if (!['browser', 'speech'].includes(body.delivery)) throw bad('Choose browser notification or spoken update')
  let deviceId = null
  if (body.delivery === 'browser') {
    const endpoint = validateEndpoint(body.endpoint)
    if (!require('./pushNotifications').getSubscription(endpoint, config.writeDir).enabled) {
      throw bad('Enable browser notifications before requesting an alert')
    }
    deviceId = endpointId(endpoint)
  }
  const clientId = body.delivery === 'speech' ? client(body.clientId) : null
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
    // Moving audio to this tab must preserve the task already being watched,
    // including a summary that is still in flight after the task ended.
    Object.assign(state.requests[sessionId], { delivery: body.delivery, deviceId, clientId })
  })
  require('../harness/agentEvents').notifyWork('completions', config.writeDir)
  return get(sessionId)
}

const claimSpeech = body => {
  const clientId = client(body?.clientId)
  const events = []
  update(state => {
    for (const event of Object.values(state.events)) {
      if (event.delivery !== 'speech' || event.clientId !== clientId || event.deliveryStatus !== 'queued') continue
      if (event.at < Date.now() - SPEECH_AGE) {
        event.deliveryStatus = 'missed'
        event.deliveryError = 'The app was unavailable for speech. Read this update in Brief.'
        continue
      }
      // Claim before returning audio work. A lost response is never replayed
      // automatically, even in another tab or after a reload.
      event.deliveryStatus = 'claimed'
      event.claimedAt = Date.now()
      events.push({ ...event })
      break
    }
  })
  return { events }
}

const finishSpeech = (id, body) => {
  const clientId = client(body?.clientId)
  if (!['spoken', 'failed'].includes(body.status)) throw bad('Invalid speech result')
  update(state => {
    const event = state.events[id]
    if (!event || event.clientId !== clientId || event.deliveryStatus !== 'claimed') return
    event.deliveryStatus = body.status
    event.deliveryError = body.status === 'failed' ? 'Audio could not play. Allow site audio and read this update in Brief.' : null
  })
  return { saved: true }
}

module.exports = { read, update, get, configure, claimSpeech, finishSpeech, MAX_AGE, SPEECH_AGE }
