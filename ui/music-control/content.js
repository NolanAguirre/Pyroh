(() => {
  const SOURCE = 'harness-speech-music'
  const ORIGINS_KEY = 'authorizedOrigins'
  const SNAPSHOT_KEY = 'musicControlSnapshot'
  const ORIGIN = location.origin
  const LEASE_MS = 30000
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const SLOT = '__harnessMusicControlV1'
  const MAX_MEDIA = 2048
  const MAX_ROOTS = 256

  if (!['http:', 'https:'].includes(location.protocol) || ORIGIN === 'null') return
  if (globalThis[SLOT]?.alive()) return
  globalThis[SLOT]?.dispose()

  const isObject = value => Boolean(value) && Object.getPrototypeOf(value) === Object.prototype
  const isUuid = value => typeof value === 'string' && value.length === 36 && UUID.test(value)
  const isRequest = value => isObject(value) && Object.keys(value).length === 6 &&
    value.source === SOURCE && value.version === 1 && value.type === 'request' &&
    isUuid(value.id) && isUuid(value.sessionId) &&
    ['acquire', 'heartbeat', 'release'].includes(value.operation)

  const isSnapshot = value => isObject(value) && Object.keys(value).length === 3 &&
    isUuid(value.epoch) && Number.isSafeInteger(value.revision) && value.revision >= 0 &&
    Array.isArray(value.leases) && value.leases.length <= 128 && value.leases.every(lease =>
      isObject(lease) && Object.keys(lease).length === 3 && isUuid(lease.sessionId) &&
      Number.isInteger(lease.tabId) && lease.tabId >= 0 && Number.isFinite(lease.expiresAt))

  const createMediaController = () => {
    const state = {
      disposed: false,
      suspended: false,
      tabId: null,
      epoch: null,
      revision: -1,
      leases: [],
      leaseHistory: new Map(),
      holding: false,
      greeting: null,
      expiryTimer: null,
      intents: new WeakMap(),
      pendingRequests: 0,
      rateStart: 0,
      rateCount: 0,
      scanQueued: false,
      optedOut: new WeakSet(),
      resumeBlocked: new WeakSet(),
      media: new Map(),
      roots: new Map(),
      paused: new Map(),
      resuming: new Map(),
      resumes: new Set(),
      callers: new Map(),
      warnings: new Set()
    }

    const alive = () => {
      try {
        return !state.disposed && Boolean(chrome.runtime.id)
      } catch {
        return false
      }
    }

    const send = message => {
      try {
        return chrome.runtime.sendMessage(message)
      } catch (error) {
        return Promise.reject(error)
      }
    }

    const report = warning => {
      if (state.warnings.has(warning)) return
      if (state.warnings.size < 8) state.warnings.add(warning)
      console.warn(`[Harness Music Control] ${warning}`)
      send({ kind: 'music-control-report', warning: warning.slice(0, 240) }).catch(() => {})
    }

    const warningText = () => [...state.warnings].join(' ').slice(0, 240)

    const fingerprint = media => ({
      src: media.getAttribute('src'),
      currentSrc: media.currentSrc,
      srcObject: media.srcObject,
      sources: JSON.stringify([...media.querySelectorAll('source')].map(source => [
        source.getAttribute('src'), source.getAttribute('type'), source.getAttribute('media')
      ])),
      tracks: media.srcObject && globalThis.MediaStream && media.srcObject instanceof MediaStream
        ? media.srcObject.getTracks().map(track => track.id).join('|')
        : ''
    })

    const unchanged = (media, record) => {
      if (!media.isConnected || media.ended || media.error) return false
      const current = fingerprint(media)
      return Object.keys(record.fingerprint).every(key => record.fingerprint[key] === current[key])
    }

    const surrender = media => {
      state.paused.delete(media)
      state.resuming.delete(media)
      state.optedOut.add(media)
    }

    const invalidate = media => {
      const resuming = state.resuming.has(media)
      state.paused.delete(media)
      state.resuming.delete(media)
      state.resumeBlocked.add(media)
      // Cancel our pending play before its old source or detached element can resume.
      if (resuming) {
        try {
          media.pause()
        } catch {}
      }
    }

    const pause = media => {
      if (!state.holding || state.suspended || state.disposed || state.optedOut.has(media) ||
        !media.isConnected || media.ended) return
      if (!media.paused && performance.now() < (state.intents.get(media) || 0)) {
        surrender(media)
        return
      }
      const previous = state.paused.get(media) || state.resuming.get(media)?.record
      if (previous && !unchanged(media, previous)) invalidate(media)
      const record = state.paused.get(media) || state.resuming.get(media)?.record
      // A new lease takes ownership back from any pending automatic resume.
      state.resuming.delete(media)
      if (media.paused && !record) return
      try {
        if (!media.paused) media.pause()
        if (!media.paused) {
          report('A media element refused to pause')
          return
        }
        state.paused.set(media, record || { fingerprint: fingerprint(media) })
      } catch {
        report('A media element could not be paused')
      }
    }

    const resume = (media, record) => {
      flushMutations()
      if (state.paused.get(media) !== record) return
      state.paused.delete(media)
      if (!media.paused || !unchanged(media, record) || state.optedOut.has(media) ||
        state.resumeBlocked.has(media)) return
      const token = { record }
      state.resuming.set(media, token)
      const task = new Promise(resolve => {
        const finish = warning => {
          if (state.resuming.get(media) === token) {
            state.resuming.delete(media)
            if (warning) report(warning)
          }
          resolve()
        }
        const timer = setTimeout(() => {
          if (state.resuming.get(media) === token) {
            // Cancel only our pending play, never a later user playback decision.
            try {
              if (unchanged(media, record)) media.pause()
            } catch {}
            finish('Automatic resume timed out; resume this media manually')
          } else resolve()
        }, 600)
        try {
          Promise.resolve(media.play()).then(() => {
            clearTimeout(timer)
            finish()
          }, () => {
            clearTimeout(timer)
            finish('Automatic resume was blocked or failed; resume this media manually')
          })
        } catch {
          clearTimeout(timer)
          finish('Automatic resume failed; resume this media manually')
        }
      })
      state.resumes.add(task)
      task.finally(() => state.resumes.delete(task))
    }

    const reconcile = () => {
      flushMutations()
      clearTimeout(state.expiryTimer)
      const now = performance.now()
      state.leases = state.leases.filter(lease => lease.deadline > now)
      const holding = state.tabId !== null && state.leases.length > 0 &&
        !state.leases.some(lease => lease.tabId === state.tabId)
      if (holding && !state.holding) {
        state.optedOut = new WeakSet()
        state.resumeBlocked = new WeakSet()
        state.warnings.clear()
      }
      state.holding = holding
      if (!state.suspended) {
        if (holding) state.media.forEach((listeners, media) => pause(media))
        else [...state.paused].forEach(([media, record]) => resume(media, record))
      }
      if (state.leases.length && !state.disposed) {
        state.expiryTimer = setTimeout(reconcile, Math.max(1,
          Math.min(...state.leases.map(lease => lease.deadline)) - performance.now()))
      }
    }

    const onMediaEvent = event => {
      const media = event.currentTarget
      flushMutations()
      const record = state.paused.get(media) || state.resuming.get(media)?.record
      if (record && (!unchanged(media, record) ||
        ['loadstart', 'emptied', 'ended', 'abort', 'error'].includes(event.type))) invalidate(media)
      if (event.type === 'play' || event.type === 'playing') {
        if (media.paused) return
        // Media events are trusted even when play() was called by site code.
        if (performance.now() < (state.intents.get(media) || 0)) {
          surrender(media)
        } else pause(media)
      }
    }

    const track = media => {
      if (state.media.has(media)) return
      if (state.media.size >= MAX_MEDIA) {
        report('The document exceeded the 2048-media limit; some media is uncontrolled')
        return
      }
      const events = ['play', 'playing', 'pause', 'seeking', 'seeked', 'ratechange', 'volumechange',
        'loadstart', 'emptied', 'ended', 'abort', 'error']
      events.forEach(type => media.addEventListener(type, onMediaEvent))
      state.media.set(media, events)
      pause(media)
    }

    const untrack = media => {
      const events = state.media.get(media) || []
      events.forEach(type => media.removeEventListener(type, onMediaEvent))
      state.media.delete(media)
      invalidate(media)
    }

    const onIntent = event => {
      if (!event.isTrusted || (!state.holding && !state.resuming.size)) return
      if (event.type === 'pointerdown' && event.button !== 0) return
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (event.type === 'keydown' && ![' ', 'Enter', 'k', 'K', 'MediaPlayPause', 'MediaPlay', 'MediaPause',
        'MediaStop'].includes(event.key)) return
      const path = event.composedPath().filter(node => node instanceof Element)
      if (path.some(node => node.isContentEditable || node.matches(
        'textarea, select, input:not([type="button"]):not([type="submit"]), [role="textbox"], [role="slider"]'
      ))) return
      const control = path.find(node => node.matches('button, [role="button"], input[type="button"], input[type="submit"]'))
      const label = control && (control.getAttribute('aria-label') || control.getAttribute('title') ||
        control.value || control.textContent || '').trim()
      const action = label?.match(/^(play|pause|resume|stop)\b/i)?.[1].toLowerCase()
      const direct = path.find(node => node instanceof HTMLMediaElement)
      const keyboard = event.type === 'keydown' && (event.key.startsWith('Media') ||
        (!control && !path.some(node => node.matches(
          'a[href], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"]'
        )) && [' ', 'k', 'K'].includes(event.key)))
      if (!direct && !action && !keyboard) return
      const controlled = control?.getAttribute('aria-controls')?.split(/\s+/)
        .map(id => control.getRootNode().getElementById?.(id))
        .filter(node => node instanceof HTMLMediaElement && node.isConnected) || []
      const candidates = direct ? [direct] : controlled.length ? controlled
        : [...state.media.keys()].filter(media => media.isConnected)
      // Custom controls are only safe to associate when there is one media target.
      if (candidates.length !== 1) return
      const media = candidates[0]
      state.intents.set(media, performance.now() + 1500)
      // A native pointer gesture may be seeking or adjusting volume. Only a
      // subsequent play event grants it control. Explicit playback controls and
      // keyboard shortcuts also preserve a pause decision that emits no event.
      if (action || keyboard || (direct && event.type === 'keydown')) surrender(media)
    }

    const scan = root => {
      if (state.disposed || !root.querySelectorAll) return
      if (root instanceof HTMLMediaElement) track(root)
      root.querySelectorAll('audio, video').forEach(track)
      const elements = root.querySelectorAll('*')
      if (elements.length > 20000) report('A large document may contain undiscovered shadow media')
      if (root instanceof Element && root.shadowRoot) observe(root.shadowRoot)
      Array.prototype.slice.call(elements, 0, 20000).forEach(element => {
        if (element.shadowRoot) observe(element.shadowRoot)
      })
    }

    const isWithin = (node, element) => node === element || node.contains(element) ||
      Boolean(element.getRootNode().host && isWithin(node, element.getRootNode().host))

    const onMutations = mutations => {
      mutations.forEach(mutation => {
        const target = mutation.target
        const media = target instanceof HTMLMediaElement ? target
          : target instanceof Element ? target.closest('audio, video') : null
        const sourceChanged = mutation.type === 'attributes'
          ? (target instanceof HTMLMediaElement && mutation.attributeName === 'src') ||
            target instanceof HTMLSourceElement
          : [...mutation.addedNodes, ...mutation.removedNodes].some(node =>
            node instanceof Element && (node.matches('source') || node.querySelector('source')))
        if (media && sourceChanged && (state.paused.has(media) || state.resuming.has(media))) invalidate(media)
        mutation.removedNodes.forEach(node => {
          state.paused.forEach((record, element) => {
            if (isWithin(node, element)) invalidate(element)
          })
          state.resuming.forEach((record, element) => {
            if (isWithin(node, element)) invalidate(element)
          })
        })
        mutation.addedNodes.forEach(node => {
          if (node instanceof Element) scan(node)
        })
      })
      if (state.scanQueued) return
      state.scanQueued = true
      queueMicrotask(() => {
        state.scanQueued = false
        state.media.forEach((listeners, media) => {
          if (!media.isConnected) untrack(media)
        })
        state.roots.forEach((observer, root) => {
          if (root.host && !root.host.isConnected) {
            observer.disconnect()
            state.roots.delete(root)
          }
        })
      })
    }

    const flushMutations = () => {
      state.roots.forEach(observer => {
        const mutations = observer.takeRecords()
        if (mutations.length) onMutations(mutations)
      })
    }

    const observe = root => {
      if (state.roots.has(root)) return
      if (state.roots.size >= MAX_ROOTS) {
        report('The document exceeded the 256-shadow-root limit; some media is uncontrolled')
        return
      }
      const observer = new MutationObserver(onMutations)
      observer.observe(root, { subtree: true, childList: true, attributes: true,
        attributeFilter: ['src', 'type', 'media'] })
      state.roots.set(root, observer)
      scan(root)
    }

    const apply = async current => {
      if (!isSnapshot(current) || state.disposed) return { ok: false }
      if (state.epoch !== current.epoch || current.revision > state.revision) {
        const previous = state.epoch === current.epoch ? state.leaseHistory : new Map()
        state.epoch = current.epoch
        state.revision = current.revision
        state.leases = current.leases.map(lease => {
          const old = previous.get(lease.sessionId)
          return { ...lease, deadline: old?.expiresAt === lease.expiresAt ? old.deadline : performance.now() +
            Math.max(0, Math.min(LEASE_MS, lease.expiresAt - Date.now())) }
        })
        // Keep expired deadlines until the worker removes them, even if the wall clock moves back.
        state.leaseHistory = new Map(state.leases.map(lease => [lease.sessionId, lease]))
      }
      reconcile()
      // Scan on lease updates as well as DOM insertion to discover late open shadows.
      state.roots.forEach((observer, root) => scan(root))
      await Promise.all([...state.resumes])
      return { ok: true, warning: warningText() || undefined }
    }

    const hello = () => {
      if (state.greeting) return state.greeting
      state.greeting = send({ kind: 'music-control-hello' }).then(async response => {
        if (!response?.ok || !Number.isInteger(response.tabId) || response.tabId < 0) return
        state.tabId = response.tabId
        await apply(response.snapshot)
      }).finally(() => { state.greeting = null })
      return state.greeting
    }

    const respond = (request, ok, warning) => {
      if (state.suspended || state.disposed) return
      window.postMessage({
        source: SOURCE, version: 1, type: 'response', id: request.id,
        sessionId: request.sessionId, ok,
        ...(warning ? { warning: warning.slice(0, 600) } : {})
      }, ORIGIN)
    }

    const cleanup = sessionId => {
      send({ kind: 'music-control-request', request: {
        source: SOURCE, version: 1, type: 'request', id: crypto.randomUUID(),
        operation: 'release', sessionId
      } }).catch(() => {})
    }

    const isAuthorized = origins => Array.isArray(origins) && origins.includes(ORIGIN)

    // A suspended tab can miss toolbar changes while it is in the back-forward cache.
    const readAuthorization = async () => {
      const data = await chrome.storage.local.get(ORIGINS_KEY)
      return isAuthorized(data[ORIGINS_KEY])
    }

    const onWindowMessage = event => {
      if (event.source !== window || event.origin !== location.origin || event.origin !== ORIGIN ||
        !isRequest(event.data) || state.suspended || state.disposed) return
      const request = event.data
      const sessionId = request.sessionId.toLowerCase()
      const known = state.callers.get(sessionId)
      // Mark release synchronously so an in-flight acquire can never report success afterwards.
      if (request.operation === 'release' && known) known.phase = 'ended'
      if (request.operation !== 'release' && known?.phase === 'ended') {
        respond(request, false, 'This session ended; use a new session ID for a new activation')
        return
      }
      if (state.callers.size >= 256 && !known) {
        respond(request, false, 'Document session limit reached; reload the reader page')
        return
      }
      const caller = known || { phase: request.operation === 'release' ? 'ended' : 'pending' }
      if (request.operation === 'release') caller.phase = 'ended'
      state.callers.set(sessionId, caller)
      const now = performance.now()
      if (now - state.rateStart >= 8000) {
        state.rateStart = now
        state.rateCount = 0
      }
      if ((state.pendingRequests >= 32 || state.rateCount >= 64) && request.operation !== 'release') {
        respond(request, false, 'Reader request rate limit reached')
        return
      }
      // Releases of known sessions bypass the rate limit, but do not create an unbounded queue.
      if (state.pendingRequests >= 64) {
        respond(request, false, 'Extension is busy; the session lease will expire within 30 seconds')
        return
      }
      state.rateCount += 1
      state.pendingRequests += 1
      const operation = { done: false }
      const finish = (ok, warning) => {
        if (operation.done) return
        operation.done = true
        clearTimeout(timer)
        state.pendingRequests -= 1
        respond(request, ok, warning)
      }
      const timer = setTimeout(() => {
        if (request.operation === 'acquire') {
          caller.phase = 'ended'
          cleanup(sessionId)
        }
        finish(false, 'Extension response timed out; any remaining pause lease expires within 30 seconds')
      }, 4100)
      readAuthorization().then(async authorized => {
        if (operation.done) return
        if (!authorized) {
          finish(false, 'This origin is not authorized; enable it with the toolbar action')
          return
        }
        if (request.operation !== 'release' && caller.phase === 'ended') {
          finish(false, 'Session was released before acquisition completed')
          return
        }
        const response = await send({ kind: 'music-control-request', request })
        if (operation.done) return
        if (!isObject(response) || response.source !== SOURCE || response.version !== 1 ||
          response.type !== 'response' || response.id !== request.id || response.sessionId !== request.sessionId ||
          typeof response.ok !== 'boolean' ||
          (response.warning !== undefined && (typeof response.warning !== 'string' || response.warning.length > 600))) {
          throw new Error('Invalid extension response')
        }
        if (request.operation === 'acquire') {
          if (caller.phase === 'ended') {
            cleanup(sessionId)
            finish(false, 'Session ended before acquisition completed')
            return
          }
          caller.phase = response.ok ? 'active' : 'ended'
        }
        if (request.operation === 'heartbeat' && !response.ok) caller.phase = 'ended'
        finish(response.ok, response.warning)
      }).catch(() => {
        if (request.operation === 'acquire') {
          caller.phase = 'ended'
          cleanup(sessionId)
        }
        finish(false, 'Extension is unavailable; any remaining pause lease expires within 30 seconds')
      })
    }

    const onRuntimeMessage = (message, sender, sendResponse) => {
      if (sender.id !== chrome.runtime.id || sender.tab || !isObject(message) ||
        Object.keys(message).length !== 3 || message.kind !== 'music-control-sync' ||
        !Number.isInteger(message.tabId) || message.tabId < 0 || !isSnapshot(message.snapshot)) return false
      if (state.tabId !== null && state.tabId !== message.tabId) return false
      state.tabId = message.tabId
      apply(message.snapshot).then(sendResponse).catch(() => sendResponse({ ok: false,
        warning: 'A media update failed; local pause leases expire within 30 seconds' }))
      return true
    }

    const onStorage = (changes, area) => {
      if (area === 'local' && changes[ORIGINS_KEY] && !isAuthorized(changes[ORIGINS_KEY].newValue)) {
        state.callers.forEach(caller => { caller.phase = 'ended' })
      }
      if (area === 'session' && changes[SNAPSHOT_KEY]?.newValue) {
        apply(changes[SNAPSHOT_KEY].newValue).catch(() => report('A media update failed'))
        if (state.tabId === null) hello().catch(() => {})
      }
    }

    const onPageHide = () => {
      state.suspended = true
      state.resuming.forEach((token, media) => invalidate(media))
      state.callers.forEach(caller => { caller.phase = 'ended' })
      send({ kind: 'music-control-depart' }).catch(() => {})
    }

    const onPageShow = () => {
      state.suspended = false
      reconcile()
      hello().catch(() => {})
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        reconcile()
        hello().catch(() => {})
      }
    }

    const dispose = () => {
      state.disposed = true
      state.holding = false
      clearTimeout(state.expiryTimer)
      flushMutations()
      state.resuming.forEach((token, media) => invalidate(media))
      state.roots.forEach(observer => observer.disconnect())
      window.removeEventListener('message', onWindowMessage)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
      document.removeEventListener('visibilitychange', onVisibility)
      document.removeEventListener('pointerdown', onIntent, true)
      document.removeEventListener('keydown', onIntent, true)
      try {
        chrome.runtime.onMessage.removeListener(onRuntimeMessage)
        chrome.storage.onChanged.removeListener(onStorage)
      } catch {}
      state.media.forEach((events, media) => events.forEach(type => media.removeEventListener(type, onMediaEvent)))
      if (!state.suspended) [...state.paused].forEach(([media, record]) => resume(media, record))
    }

    const start = () => {
      window.addEventListener('message', onWindowMessage)
      window.addEventListener('pagehide', onPageHide)
      window.addEventListener('pageshow', onPageShow)
      document.addEventListener('visibilitychange', onVisibility)
      document.addEventListener('pointerdown', onIntent, true)
      document.addEventListener('keydown', onIntent, true)
      chrome.runtime.onMessage.addListener(onRuntimeMessage)
      chrome.storage.onChanged.addListener(onStorage)
      observe(document)
      hello().catch(() => {})
    }

    return { alive, start, dispose }
  }

  const controller = createMediaController()
  globalThis[SLOT] = controller
  controller.start()
})()
