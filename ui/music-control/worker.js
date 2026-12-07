const SOURCE = 'harness-speech-music'
const LEASE_MS = 30000
const REQUEST_MS = 3300
const STATE_KEY = 'musicControlState'
const SNAPSHOT_KEY = 'musicControlSnapshot'
const ORIGINS_KEY = 'authorizedOrigins'
const ALARM = 'music-control-expiry'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_SESSIONS = 128
const MAX_OWNERS = 512
const MAX_RETIRED = 256

const isObject = value => Boolean(value) && Object.getPrototypeOf(value) === Object.prototype
const isUuid = value => typeof value === 'string' && value.length === 36 && UUID.test(value)
const originOf = value => {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : null
  } catch {
    return null
  }
}

const isRequest = value => isObject(value) && Object.keys(value).length === 6 &&
  value.source === SOURCE && value.version === 1 && value.type === 'request' &&
  isUuid(value.id) && isUuid(value.sessionId) &&
  ['acquire', 'heartbeat', 'release'].includes(value.operation)

const bounded = (promise, deadline, message = 'Extension operation timed out') => {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), Math.max(0, deadline - performance.now()))
    Promise.resolve(promise).then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

const createCoordinator = () => {
  const runtime = {
    state: null,
    origins: [],
    queue: Promise.resolve(),
    pending: 0,
    warnings: []
  }

  const snapshot = () => ({
    epoch: runtime.state.epoch,
    revision: runtime.state.revision,
    leases: Object.values(runtime.state.sessions).map(session => ({
      sessionId: session.sessionId,
      tabId: session.tabId,
      expiresAt: session.expiresAt
    }))
  })

  const persist = async () => {
    runtime.state.revision += 1
    await chrome.storage.session.set({
      [STATE_KEY]: runtime.state,
      [SNAPSHOT_KEY]: snapshot()
    })
  }

  const retire = (owner, sessionId) => {
    if (!owner.retired.includes(sessionId)) {
      if (owner.retired.length < MAX_RETIRED) owner.retired.push(sessionId)
      else owner.blocked = true
    }
  }

  const removeSession = sessionId => {
    const session = runtime.state.sessions[sessionId]
    if (!session) return
    const owner = runtime.state.owners[session.documentId]
    if (owner) retire(owner, sessionId)
    delete runtime.state.sessions[sessionId]
  }

  const prune = () => {
    const expired = Object.values(runtime.state.sessions).filter(session => session.expiresAt <= Date.now())
    expired.forEach(session => removeSession(session.sessionId))
    return expired.length > 0
  }

  const ready = (async () => {
    await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })
    const [sessionData, localData] = await Promise.all([
      chrome.storage.session.get(STATE_KEY),
      chrome.storage.local.get(ORIGINS_KEY)
    ])
    runtime.origins = Array.isArray(localData[ORIGINS_KEY])
      ? localData[ORIGINS_KEY].filter(origin => originOf(origin) === origin).slice(0, 512)
      : []
    runtime.state = sessionData[STATE_KEY] || {
      epoch: crypto.randomUUID(), revision: 0, sessions: {}, owners: {}
    }
    prune()
    await persist()
    await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 })
  })()

  const serial = task => {
    const next = runtime.queue.then(() => ready).then(task)
    runtime.queue = next.catch(() => {})
    return next
  }

  const identity = (sender, allowInactive = false) => {
    const origin = originOf(sender.url)
    if (sender.id !== chrome.runtime.id || !Number.isInteger(sender.tab?.id) || sender.tab.id < 0 ||
      !Number.isInteger(sender.frameId) || sender.frameId < 0 || !isUuid(sender.documentId) ||
      !origin || sender.origin !== origin ||
      (!allowInactive && sender.documentLifecycle && sender.documentLifecycle !== 'active')) {
      throw new Error('Only active HTTP(S) documents may use music control')
    }
    return { tabId: sender.tab.id, frameId: sender.frameId, documentId: sender.documentId, origin }
  }

  const validateDocument = async (owner, deadline) => {
    const frame = await bounded(chrome.webNavigation.getFrame({
      tabId: owner.tabId, frameId: owner.frameId
    }), deadline)
    if (!frame || frame.documentId !== owner.documentId || originOf(frame.url) !== owner.origin ||
      (frame.documentLifecycle && frame.documentLifecycle !== 'active')) {
      throw new Error('Reader document changed or is no longer active')
    }
  }

  const sameOwner = (left, right) => left.documentId === right.documentId &&
    left.tabId === right.tabId && left.frameId === right.frameId && left.origin === right.origin

  const ownerFor = owner => {
    const existing = runtime.state.owners[owner.documentId]
    if (existing) {
      if (!sameOwner(existing, owner)) throw new Error('Reader identity mismatch')
      return existing
    }
    if (Object.keys(runtime.state.owners).length >= MAX_OWNERS) {
      throw new Error('Reader document limit reached; close unused reader tabs')
    }
    const created = { ...owner, retired: [], blocked: false }
    runtime.state.owners[owner.documentId] = created
    return created
  }

  const warn = warning => {
    runtime.warnings.push({ at: Date.now(), warning: warning.slice(0, 240) })
    runtime.warnings = runtime.warnings.filter(item => item.at > Date.now() - LEASE_MS).slice(-16)
  }

  const warnings = extra => [...new Set([
    ...extra,
    ...runtime.warnings.filter(item => item.at > Date.now() - LEASE_MS).map(item => item.warning)
  ])].join(' ').slice(0, 600)

  const sendSnapshot = async (tabId, documentId, current, deadline) => {
    const message = { kind: 'music-control-sync', tabId, snapshot: current }
    const send = () => chrome.tabs.sendMessage(tabId, message, { documentId })
    try {
      return await bounded(send(), Math.min(deadline, performance.now() + 900))
    } catch {
      if (performance.now() >= deadline - 150) throw new Error('Media frame unavailable')
      await bounded(chrome.scripting.executeScript({
        target: { tabId, documentIds: [documentId] }, files: ['content.js']
      }), deadline - 100)
      return bounded(send(), deadline)
    }
  }

  const distribute = async (current, deadline) => {
    const issues = new Set()
    const budget = { frames: 0 }
    const tabs = await bounded(chrome.tabs.query({}), deadline)
    if (tabs.length > 256) issues.add('Only the first 256 tabs were contacted')
    await Promise.all(tabs.slice(0, 256).map(async tab => {
      try {
        const frames = await bounded(chrome.webNavigation.getAllFrames({ tabId: tab.id }), deadline)
        const eligible = (frames || []).filter(frame => originOf(frame.url) && isUuid(frame.documentId) &&
          (!frame.documentLifecycle || frame.documentLifecycle === 'active'))
        if (eligible.length > 128) issues.add('A tab exceeded the 128-frame access limit')
        await Promise.all(eligible.slice(0, 128).map(async frame => {
          if (budget.frames >= 2048) {
            issues.add('The 2048-frame synchronization limit was reached; some media is uncontrolled')
            return
          }
          budget.frames += 1
          try {
            const response = await sendSnapshot(tab.id, frame.documentId, current, deadline)
            if (!response?.ok) issues.add('Some media frames did not confirm the update')
            if (response?.warning) issues.add(response.warning.slice(0, 240))
          } catch {
            issues.add('Some HTTP(S) frames were inaccessible or slow; playback updates were not confirmed')
          }
        }))
      } catch {
        if (originOf(tab.url)) issues.add('Some HTTP(S) tabs could not be inspected')
      }
    }))
    return [...issues]
  }

  const cleanupAcquire = (owner, sessionId) => serial(async () => {
    const session = runtime.state.sessions[sessionId]
    if (session && sameOwner(session, owner)) removeSession(sessionId)
    const record = ownerFor(owner)
    retire(record, sessionId)
    await persist()
  }).catch(() => warn('Acquisition cleanup failed; local pause leases expire within 30 seconds'))

  const control = async (request, owner, token) => {
    const sessionId = request.sessionId.toLowerCase()
    await bounded(ready, token.deadline)
    await validateDocument(owner, token.deadline)
    const current = await serial(async () => {
      if (token.cancelled || performance.now() >= token.deadline) throw new Error('Request deadline exceeded')
      if (!runtime.origins.includes(owner.origin)) throw new Error('This origin is not authorized; enable it with the toolbar action')
      prune()
      const record = ownerFor(owner)
      const existing = runtime.state.sessions[sessionId]
      if (existing && !sameOwner(existing, owner)) throw new Error('Session belongs to a different document')
      if (request.operation === 'release') {
        if (existing) removeSession(sessionId)
        retire(record, sessionId)
      } else {
        if (record.retired.includes(sessionId) || record.blocked) {
          throw new Error('Session already ended or document session limit reached; use a new activation or reload')
        }
        if (request.operation === 'heartbeat' && !existing) throw new Error('Session is absent or expired; start a new activation')
        if (!existing && (Object.keys(runtime.state.sessions).length >= MAX_SESSIONS ||
          Object.values(runtime.state.sessions).filter(session => session.documentId === owner.documentId).length >= 16)) {
          throw new Error('Active session limit reached')
        }
        runtime.state.sessions[sessionId] = { ...owner, sessionId, expiresAt: Date.now() + LEASE_MS }
      }
      await persist()
      return snapshot()
    })
    if (token.cancelled) throw new Error('Request deadline exceeded')
    const issues = request.operation === 'heartbeat' ? [] : await distribute(
      current, Math.min(token.deadline - 250, performance.now() + 2200)
    )
    if (request.operation !== 'release') {
      await validateDocument(owner, token.deadline)
      await serial(() => {
        const session = runtime.state.sessions[sessionId]
        if (token.cancelled || !runtime.origins.includes(owner.origin) || !session ||
          !sameOwner(session, owner) || session.expiresAt <= Date.now()) {
          throw new Error('Session ended before acknowledgement')
        }
      })
    }
    return { ok: true, warning: warnings(issues) || undefined }
  }

  const dropOwners = predicate => serial(async () => {
    const removed = Object.values(runtime.state.owners).filter(predicate)
    const documents = new Set(removed.map(owner => owner.documentId))
    Object.values(runtime.state.sessions).forEach(session => {
      if (documents.has(session.documentId)) delete runtime.state.sessions[session.sessionId]
    })
    removed.forEach(owner => delete runtime.state.owners[owner.documentId])
    if (removed.length || prune()) await persist()
  })

  const reply = (request, result) => ({
    source: SOURCE, version: 1, type: 'response', id: request.id,
    sessionId: request.sessionId, ok: result.ok,
    ...(result.warning ? { warning: result.warning.slice(0, 600) } : {})
  })

  const onMessage = (message, sender, sendResponse) => {
    if (!isObject(message) || typeof message.kind !== 'string') return false
    const context = { owner: null }
    try {
      context.owner = identity(sender, message.kind === 'music-control-depart')
    } catch {
      return false
    }
    const owner = context.owner
    if (message.kind === 'music-control-depart' && Object.keys(message).length === 1) {
      dropOwners(record => sameOwner(record, owner)).catch(() => {})
      return false
    }
    if (message.kind === 'music-control-report' && Object.keys(message).length === 2 &&
      typeof message.warning === 'string' && message.warning.length <= 240) {
      warn(message.warning)
      return false
    }
    if (message.kind === 'music-control-hello' && Object.keys(message).length === 1) {
      bounded(ready, performance.now() + REQUEST_MS).then(async () => {
        await validateDocument(owner, performance.now() + 700)
        sendResponse({ ok: true, tabId: owner.tabId, snapshot: snapshot() })
      }).catch(() => sendResponse({ ok: false }))
      return true
    }
    if (message.kind !== 'music-control-request' || Object.keys(message).length !== 2 || !isRequest(message.request)) return false
    const request = message.request
    if (runtime.pending >= 64) {
      sendResponse(reply(request, { ok: false, warning: 'Extension is busy; existing leases still expire within 30 seconds' }))
      return false
    }
    runtime.pending += 1
    const token = { cancelled: false, finished: false, deadline: performance.now() + REQUEST_MS }
    const finish = result => {
      if (token.finished) return
      token.finished = true
      runtime.pending -= 1
      clearTimeout(timer)
      sendResponse(reply(request, result))
    }
    const fail = warning => {
      token.cancelled = true
      if (request.operation === 'acquire') cleanupAcquire(owner, request.sessionId.toLowerCase())
      finish({ ok: false, warning })
    }
    const timer = setTimeout(() => fail('Extension deadline exceeded; any remaining pause lease expires within 30 seconds'), REQUEST_MS)
    control(request, owner, token).then(finish).catch(error => fail(
      `${error.message || 'Music control failed'}. Any remaining pause lease expires within 30 seconds`
    ))
    return true
  }

  const updateAction = async tab => {
    await ready
    const origin = originOf(tab.url)
    const enabled = origin && runtime.origins.includes(origin)
    await Promise.all([
      chrome.action.setBadgeText({ tabId: tab.id, text: origin ? enabled ? 'ON' : 'OFF' : 'N/A' }),
      chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: enabled ? '#217346' : '#5b616e' }),
      chrome.action.setTitle({ tabId: tab.id, title: origin
        ? `Music control: ${enabled ? 'ON' : 'OFF'} for ${origin} — click to ${enabled ? 'revoke' : 'authorize'} this origin`
        : 'Music control unavailable — open an HTTP(S) page' })
    ])
  }

  const onAction = async tab => {
    const origin = originOf(tab.url)
    if (!origin) return updateAction(tab)
    await serial(async () => {
      const enabled = runtime.origins.includes(origin)
      if (!enabled && runtime.origins.length >= 512) throw new Error('Authorized origin limit reached')
      const next = enabled ? runtime.origins.filter(value => value !== origin) : [...runtime.origins, origin]
      await chrome.storage.local.set({ [ORIGINS_KEY]: next })
      runtime.origins = next
      if (enabled) {
        Object.values(runtime.state.sessions).filter(session => session.origin === origin)
          .forEach(session => removeSession(session.sessionId))
      }
      await persist()
    })
    const tabs = await chrome.tabs.query({})
    await Promise.allSettled(tabs.map(updateAction))
    const issues = await distribute(snapshot(), performance.now() + 2500)
    issues.forEach(warn)
    if (issues.length) {
      await chrome.action.setTitle({ tabId: tab.id, title:
        `Music control: ${runtime.origins.includes(origin) ? 'ON' : 'OFF'} for ${origin} — some frames need reload or browser site access; click to ${runtime.origins.includes(origin) ? 'revoke' : 'authorize'}` })
    }
  }

  const sweep = async () => {
    const current = await serial(async () => {
      if (prune()) await persist()
      return Object.values(runtime.state.owners)
    })
    const stale = await Promise.all(current.map(async owner => {
      try {
        const frame = await bounded(chrome.webNavigation.getFrame({
          tabId: owner.tabId, frameId: owner.frameId
        }), performance.now() + 1000)
        return !frame || frame.documentId !== owner.documentId || originOf(frame.url) !== owner.origin
          ? owner.documentId : null
      } catch {
        // An API timeout is not proof of navigation; retain terminal session IDs.
        return null
      }
    }))
    const ids = new Set(stale.filter(Boolean))
    if (ids.size) await dropOwners(owner => ids.has(owner.documentId))
  }

  return { onMessage, onAction, updateAction, dropOwners, sweep, ready }
}

const coordinator = createCoordinator()
chrome.runtime.onMessage.addListener(coordinator.onMessage)
chrome.action.onClicked.addListener(tab => {
  coordinator.onAction(tab).catch(() => {
    chrome.action.setBadgeText({ tabId: tab.id, text: 'ERR' }).catch(() => {})
    chrome.action.setTitle({ tabId: tab.id, title: 'Music control could not update access; click to retry. Existing leases expire within 30 seconds.' }).catch(() => {})
  })
})
chrome.tabs.onRemoved.addListener(tabId => {
  coordinator.dropOwners(owner => owner.tabId === tabId).catch(() => {})
})
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  coordinator.dropOwners(owner => owner.tabId === removedTabId).catch(() => {})
  chrome.tabs.get(addedTabId).then(coordinator.updateAction).catch(() => {})
})
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.url || change.status === 'complete') coordinator.updateAction(tab).catch(() => {})
})
chrome.tabs.onActivated.addListener(info => {
  chrome.tabs.get(info.tabId).then(coordinator.updateAction).catch(() => {})
})
chrome.webNavigation.onCommitted.addListener(details => {
  coordinator.dropOwners(owner => owner.tabId === details.tabId &&
    (details.frameId === 0 || owner.frameId === details.frameId) && owner.documentId !== details.documentId).catch(() => {})
})
chrome.webNavigation.onErrorOccurred.addListener(details => {
  if (details.documentId) coordinator.dropOwners(owner => owner.documentId === details.documentId).catch(() => {})
})
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === ALARM) coordinator.sweep().catch(() => {})
})
coordinator.ready.then(async () => {
  const tabs = await chrome.tabs.query({})
  await Promise.allSettled(tabs.map(coordinator.updateAction))
}).catch(() => {})
