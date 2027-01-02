import { createVoiceClient } from 'component-library'
import { at, base, splitId, tagId } from './common/serviceRoutes'
import { jobPriority } from './common/jobs'

const EDITOR_CHUNK_BYTES = 4 * 1024 * 1024

const fail = async (res) => {
  let body = null
  try {
    body = await res.json()
  } catch {
    // ignore
  }
  const error = new Error((body && body.error) || res.statusText || `HTTP ${res.status}`)
  error.status = res.status
  error.body = body
  if (body && body.mtime !== undefined) error.mtime = body.mtime
  throw error
}

const json = async (res) => {
  if (!res.ok) return fail(res)
  return res.json()
}

const empty = async (res) => {
  if (!res.ok) return fail(res)
  return null
}

const send = (method, url, body, signal) =>
  fetch(url, {
    method,
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  })

const post = (url, body, signal) => send('POST', url, body, signal).then(json)

const watchRequest = async (machine, { id, query, method = 'GET', body, signal, revision } = {}) => {
  if (id === '.' || id === '..' || id === '') throw new Error('Invalid watch ID')
  const path = id ? `/${encodeURIComponent(id)}` : ''
  const suffix = query?.q !== undefined ? '/grep' : ''
  const search = query ? `?${new URLSearchParams(query)}` : ''
  const headers = { 'X-Harness-File-Watcher': '1' }
  if (revision != null) headers['If-Match'] = `"${revision}"`
  if (body) headers['Content-Type'] = 'application/json'
  return fetch(at(machine, `/api/file-watcher/watches${path}${suffix}${search}`), {
    method, signal, headers, cache: 'no-store', body: JSON.stringify(body),
  }).then(json)
}

const distributed = async (machine, path, method = 'GET', body) => {
  const url = at(machine, `/api/distributed/${path}`)
  const response = body === undefined
    ? await fetch(url, { method, cache: 'no-store' })
    : await send(method, url, body)
  if (response.status === 404) return null
  return json(response)
}

const peerPath = peerId => `peers/${encodeURIComponent(peerId)}`
const mirroredQuestions = (sessionId, questionId, answer) => {
  const { machine, id } = splitId(sessionId)
  const path = `questions/${encodeURIComponent(id)}`
  if (questionId === undefined) return distributed(machine, path)
  return distributed(machine, `${path}/${encodeURIComponent(questionId)}/answer`, 'POST', { answer })
}

const diagramsUrl = (workspaceId, diagramId) => {
  const { machine, id } = splitId(workspaceId)
  const path = `/api/workspaces/${encodeURIComponent(id)}/diagrams`
  return at(machine, diagramId ? `${path}/${encodeURIComponent(diagramId)}` : path)
}

// Multi-machine: ids from a remote machine carry an `@<machine>` suffix and
// their requests go through nginx at /m/<machine>/. No machines = local only.
const ROUTES_CACHE_KEY = 'harness.cache.routes.v1'
const readCachedMachines = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(ROUTES_CACHE_KEY) || 'null')
    if (!saved || typeof saved !== 'object') return null
    return {
      revision: typeof saved.revision === 'string' ? saved.revision : null,
      self: typeof saved.self === 'string' ? saved.self : null,
      machines: Array.isArray(saved.machines) ? saved.machines.filter(item => typeof item === 'string') : [],
    }
  } catch {
    return null
  }
}

const writeCachedMachines = (routes) => {
  try {
    localStorage.setItem(ROUTES_CACHE_KEY, JSON.stringify(routes))
  } catch {
    // ignore storage errors
  }
}

let machinesRequest = null
let lastRoutes = readCachedMachines()
const loadMachines = () => {
  if (!machinesRequest) {
    const request = fetch(at(null, '/machines.json'), { cache: 'no-store' })
      .then(async response => {
        const data = await json(response)
        if (machinesRequest !== request) return loadMachines()
        const routes = {
          // The public list omits hosts. A replacement can change only the address.
          revision: response.headers.get('etag') || response.headers.get('last-modified'),
          self: data.self || null,
          machines: Array.isArray(data.machines) ? data.machines : [],
        }
        const changed = lastRoutes && JSON.stringify(lastRoutes) !== JSON.stringify(routes)
        lastRoutes = routes
        writeCachedMachines(routes)
        if (changed) window.dispatchEvent(new Event('pyroh:remotes-changed'))
        return routes
      })
      .catch(() => {
        if (!lastRoutes) lastRoutes = { self: null, machines: [] }
        return lastRoutes
      })
      .finally(() => {
        if (machinesRequest === request) machinesRequest = null
      })
    machinesRequest = request
  }
  return machinesRequest
}

const tagWorkspace = (workspace, machine) => (machine && workspace ? {
  ...workspace,
  id: tagId(workspace.id, machine),
  name: `${workspace.name}@${machine}`,
  machine,
} : workspace)

const tagSession = (session, machine) => (machine && session ? {
  ...session,
  id: tagId(session.id, machine),
  workspaceId: tagId(session.workspaceId, machine),
  sourceSessionId: tagId(session.sourceSessionId, machine),
  parentSessionId: tagId(session.parentSessionId, machine),
  ...(session.parentWorkspaceId ? { parentWorkspaceId: tagId(session.parentWorkspaceId, machine) } : {}),
  ...(session.epicJob?.executionWorkspaceId ? { epicJob: {
    ...session.epicJob,
    executionWorkspaceId: tagId(session.epicJob.executionWorkspaceId, machine),
    preparationSessionId: tagId(session.epicJob.preparationSessionId, machine),
  } } : {}),
  rootSessionId: tagId(session.rootSessionId, machine),
  sidebarSummarizerOf: tagId(session.sidebarSummarizerOf, machine),
  ...(Array.isArray(session.sidebarPath) ? {
    sidebarPath: session.sidebarPath.map(entry => entry?.kind === 'session'
      ? { ...entry, id: tagId(entry.id, machine) }
      : entry),
  } : {}),
  ...(session.runAfter ? {
    runAfter: {
      ...session.runAfter,
      sessionId: tagId(session.runAfter.sessionId, machine),
    },
  } : {}),
  machine,
} : session)

const tagTerminal = (terminal, machine) => (machine && terminal ? {
  ...terminal,
  id: tagId(terminal.id, machine),
  workspaceId: tagId(terminal.workspaceId, machine),
  sessionId: tagId(terminal.sessionId, machine),
  groupId: tagId(terminal.groupId, machine),
  machine,
} : terminal)

const tagGroup = (group, machine) => (machine && group ? {
  ...group,
  id: tagId(group.id, machine),
  workspaceId: tagId(group.workspaceId, machine),
  machine,
} : group)

const tagCouncil = (run, machine) => (machine && run ? {
  ...run,
  id: tagId(run.id, machine),
  workspaceId: tagId(run.workspaceId, machine),
  ...(run.members ? { members: run.members.map(member => ({ ...member, sessionId: tagId(member.sessionId, machine) })) } : {}),
  ...(run.reviewers ? { reviewers: run.reviewers.map(session => tagSession(session, machine)) } : {}),
  ...(run.matcher ? { matcher: tagSession(run.matcher, machine) } : {}),
  ...(run.reporter && typeof run.reporter === 'object' ? {
    reporter: { ...tagSession(run.reporter, machine), sessionId: tagId(run.reporter.sessionId, machine) },
  } : {}),
  ...(run.reporterSessionId ? { reporterSessionId: tagId(run.reporterSessionId, machine) } : {}),
} : run)

const tagVisionMode = (run, machine) => (machine && run ? {
  ...run,
  id: tagId(run.id, machine),
  workspaceId: tagId(run.workspaceId, machine),
  ...(Array.isArray(run.cycles) ? { cycles: run.cycles.map(cycle => ({
    ...cycle,
    ...(Array.isArray(cycle.summaries) ? { summaries: cycle.summaries.map(summary => ({ ...summary, sessionId: tagId(summary.sessionId, machine) })) } : {}),
    ...(cycle.council ? { council: { ...cycle.council, runId: tagId(cycle.council.runId, machine) } } : {}),
    ...(cycle.implementation ? { implementation: { ...cycle.implementation, sessionId: tagId(cycle.implementation.sessionId, machine) } } : {}),
    ...(cycle.changelog ? { changelog: { ...cycle.changelog, sessionId: tagId(cycle.changelog.sessionId, machine) } } : {}),
    ...(cycle.statusRefresh?.sessionId ? { statusRefresh: { ...cycle.statusRefresh, sessionId: tagId(cycle.statusRefresh.sessionId, machine) } } : {}),
  })) } : {}),
} : run)

// Runs `fn(machine)` on every machine; unreachable machines are skipped.
const eachMachine = async (fn, routes) => {
  const { self, machines } = routes || await loadMachines()
  const targets = self && machines.includes(self) ? machines : [null, ...machines]
  const results = await Promise.allSettled(targets.map(fn))
  const ok = results.filter((result) => result.status === 'fulfilled').map((result) => result.value)
  if (!ok.length) throw results[0].reason
  return ok
}

const fsQuery = (workspace, params) => {
  const query = new URLSearchParams()
  if (workspace) query.set('workspace', workspace)
  Object.entries(params).forEach(([key, value]) => query.set(key, value ?? ''))
  return query
}

const fsBody = (workspace, body) => (workspace ? { workspace, ...body } : body)

// Splits a tagged workspace id into the machine and the request query/body.
const fsTarget = (workspace) => {
  const { id, machine } = splitId(workspace)
  return {
    machine,
    query: (params) => fsQuery(id, params),
    body: (body) => fsBody(id, body),
  }
}

const sessionUrl = (sessionId, suffix = '') => {
  const { id, machine } = splitId(sessionId)
  return { machine, url: at(machine, `/api/sessions/${encodeURIComponent(id)}${suffix}`) }
}

const patchSession = (sessionId, body, suffix = '') => {
  const { machine, url } = sessionUrl(sessionId, suffix)
  return send('PATCH', url, body).then(json).then((data) => ({ ...data, session: tagSession(data.session, machine) }))
}

const sessionPost = (sessionId, suffix, body, signal) => {
  const { machine, url } = sessionUrl(sessionId, suffix)
  return post(url, body, signal).then((data) => data ? {
    ...data,
    ...(data.session ? { session: tagSession(data.session, machine) } : {}),
    ...(data.run ? { run: { ...data.run, sessionId: tagId(data.run.sessionId, machine) } } : {}),
  } : data)
}

const tagSubmission = (submission, machine) => {
  if (!submission?.result) return submission
  const { result } = submission
  return {
    ...submission,
    result: {
      ...result,
      ...(result.session ? { session: tagSession(result.session, machine) } : {}),
      ...(result.run ? { run: { ...result.run, sessionId: tagId(result.run.sessionId, machine) } } : {}),
    },
  }
}

const sortSessions = (sessions, { orderBy = 'createdAt', order = 'desc', limit, fields } = {}) => {
  const sign = order === 'asc' ? 1 : -1
  const timestamp = session => session[orderBy] || (fields === 'jobs' && session.createdAt) || 0
  const sorted = [...sessions].sort((a, b) => {
    const priority = fields === 'jobs' ? jobPriority(a) - jobPriority(b) : 0
    return priority || sign * (timestamp(a) - timestamp(b))
  })
  return limit === undefined ? sorted : sorted.slice(0, limit)
}

const listTerminalItems = async (kind, key, tag, workspace, { all = false } = {}) => {
  if (!all) {
    const target = fsTarget(workspace)
    const data = await fetch(at(target.machine, `/api/terminal${kind}?${target.query({})}`)).then(json)
    return { ...data, [key]: data[key].map((item) => tag(item, target.machine)) }
  }
  const lists = await eachMachine(async (machine) => {
    const data = await fetch(at(machine, `/api/terminal${kind}?all=1`)).then(json)
    return data[key].map((item) => tag(item, machine))
  })
  return { [key]: lists.flat() }
}

const mcpUrl = (workspaceId, scope, suffix = '') => {
  const { id, machine } = splitId(workspaceId)
  return at(workspaceId ? machine : scope, `/api${id ? `/workspaces/${encodeURIComponent(id)}` : ''}/registry/mcp${suffix}`)
}

const getUiSettings = async (scope, { signal } = {}) => {
  await settingsSaves.get(scope)?.catch(() => {})
  return fetch(at(scope, '/api/ui'), { signal, cache: 'no-store' }).then(json)
}

const sessionDefaults = new Map()
const DEFAULTS_REFRESH_DELAY = 60000
const defaultsScope = (machine) => machine || null

const cacheSessionDefaults = (machine, config) => {
  sessionDefaults.set(defaultsScope(machine), { config, updatedAt: Date.now() })
  return config
}

const loadSessionDefaults = (machine, useCache = false) => {
  const key = defaultsScope(machine)
  const entry = sessionDefaults.get(key) || {}
  if (entry.request) return entry.request
  if (useCache && Date.now() - entry.updatedAt < DEFAULTS_REFRESH_DELAY) return Promise.resolve(entry.config)

  entry.request = fetch(at(key, '/api/session-defaults'), { cache: 'no-store' })
    .then(json)
    .then(config => {
      // A save may have replaced this entry while the read was in flight.
      if (sessionDefaults.get(key) !== entry) return sessionDefaults.get(key).config
      if (!config?.harness) throw new Error('Invalid session defaults')
      return cacheSessionDefaults(key, config)
    })
    .finally(() => { entry.request = null })
  sessionDefaults.set(key, entry)
  return entry.request
}

const createApi = scope => ({
  machine: scope,
  cachedMachines: () => lastRoutes,
  subscribeRoute: (id, listener) => {
    if (!splitId(id).machine) return () => {}
    window.addEventListener('pyroh:remotes-changed', listener)
    return () => window.removeEventListener('pyroh:remotes-changed', listener)
  },
  tag: id => tagId(id, scope),
  serviceUrl: path => at(scope, path),
  forWorkspace: id => apiFor(id),
  getPushConfig: async sessionId => {
    const machine = sessionId ? splitId(sessionId).machine : scope
    const [push, machines] = await Promise.all([
      fetch(at(machine, '/api/push/config'), { cache: 'no-store' }).then(json),
      loadMachines(),
    ])
    return { ...push, machine: machine || (machines.self && machines.machines.includes(machines.self) ? machines.self : null) }
  },
  getPushSubscription: (endpoint, sessionId) => post(at(sessionId ? splitId(sessionId).machine : scope, '/api/push/subscriptions/status'), { endpoint }),
  savePushSubscription: (subscription, machine, { refreshOnly = false, sessionId } = {}) => send('PUT', at(sessionId ? splitId(sessionId).machine : scope, '/api/push/subscriptions'), { subscription, machine, refreshOnly }).then(json),
  deletePushSubscription: (endpoint, sessionId) => send('DELETE', at(sessionId ? splitId(sessionId).machine : scope, '/api/push/subscriptions'), { endpoint }).then(json),
  getCompletionNotification: sessionId => {
    const { id, machine } = splitId(sessionId)
    return fetch(at(machine, `/api/sessions/${encodeURIComponent(id)}/completion-notification`), { cache: 'no-store' }).then(json)
  },
  saveCompletionNotification: (sessionId, body) => {
    const { id, machine } = splitId(sessionId)
    return send('PUT', at(machine, `/api/sessions/${encodeURIComponent(id)}/completion-notification`), body).then(json)
  },
  claimLocalCompletion: (machine, clientId) =>
    post(at(machine, '/api/completion-notifications/local/claim'), { clientId }),
  finishLocalCompletion: (machine, id, clientId, status) =>
    post(at(machine, `/api/completion-notifications/${encodeURIComponent(id)}/local`), { clientId, status }),
  claimCompletionSpeech: async clientId => (await eachMachine(async machine => {
    const result = await post(at(machine, '/api/completion-notifications/speech/claim'), { clientId })
    return result.events.map(event => ({ ...event, machine,
      sessionId: tagId(event.sessionId, machine), workspaceId: tagId(event.workspaceId, machine) }))
  })).flat(),
  finishCompletionSpeech: (event, clientId, status) => post(at(event.machine,
    `/api/completion-notifications/${encodeURIComponent(event.id)}/speech`), { clientId, status }),
  ...createVoiceClient({ voiceBaseUrl: at(scope, '/api/voice'), getUiSettings: options => getUiSettings(scope, options) }),
  getSetup: ({ signal } = {}) =>
    fetch(at(scope, '/api/setup'), { signal, cache: 'no-store' }).then(json),
  initializeSetup: () => post(at(scope, '/api/setup/initialize')),
  updateSetup: (changes) => send('PATCH', at(scope, '/api/setup'), { changes }).then(json),
  getMcpRegistry: (workspaceId, { signal } = {}) =>
    fetch(mcpUrl(workspaceId, scope), { signal, cache: 'no-store' }).then(json),
  putMcpService: (workspaceId, localId, body) =>
    send('PUT', mcpUrl(workspaceId, scope, `/services/${encodeURIComponent(localId)}`), body).then(json),
  deleteMcpService: (workspaceId, localId, body) =>
    send('DELETE', mcpUrl(workspaceId, scope, `/services/${encodeURIComponent(localId)}`), body).then(json),
  patchMcpSettings: (workspaceId, body) =>
    send('PATCH', mcpUrl(workspaceId, scope, '/settings'), body).then(json),
  getUsage: ({ start, end, refresh = false, signal } = {}) => {
    const query = new URLSearchParams({ start, end })
    if (refresh) query.set('refresh', 'true')
    return fetch(at(scope, `/api/usage?${query}`), { signal, cache: 'no-store' }).then(json)
  },
  getSchedulerJobs: ({ signal } = {}) =>
    fetch(at(scope, '/api/scheduler/jobs'), { signal, cache: 'no-store' }).then(json),
  listWatches: async (grep, signal) => {
    const watches = []
    let offset = 0
    while (offset !== null) {
      const query = { ...(grep ? { grep } : {}), offset, limit: 100 }
      const { items, next } = await watchRequest(scope, { query, signal })
      watches.push(...items)
      if (next !== null && (!Number.isInteger(next) || next <= offset)) throw new Error('Invalid watch list offset')
      offset = next
    }
    return watches
  },
  getWatch: (id, signal) => watchRequest(scope, { id, signal }),
  createWatch: body => watchRequest(scope, { method: 'POST', body }),
  updateWatch: (id, body, revision) => watchRequest(scope, { id, method: 'PATCH', body, revision }),
  deleteWatch: (id, revision) => watchRequest(scope, { id, method: 'DELETE', revision }),
  grepWatch: (id, q, offset, signal, revision) => watchRequest(scope, { id, query: { q, offset, limit: 100 }, signal, revision }),
  requestKanbanAssistant: input => post(at(scope, '/api/kanban/requests'), {
    ...input, workspaceId: splitId(input.workspaceId).id,
  }),
  getKanbanAssistant: (id, { signal } = {}) => fetch(at(scope, `/api/kanban/requests/${encodeURIComponent(id)}`), { signal, cache: 'no-store' }).then(json),
  listKanbanSessions: async ({ signal } = {}) => {
    const { sessions } = await fetch(at(scope, '/api/kanban/sessions'), { signal, cache: 'no-store' }).then(json)
    return sessions.map(session => tagSession(session, scope))
  },
  getBriefing: async ({ signal } = {}) => {
    const { machines, self } = await loadMachines()
    const topicsFor = async machine => {
      const state = await fetch(at(machine, '/api/briefing'), { signal, cache: 'no-store' }).then(json)
      const topics = (state.topics || []).map(topic => ({ ...topic, id: tagId(topic.id, machine),
        workspaceId: tagId(topic.workspaceId, machine),
        briefs: topic.briefs.map(brief => {
          const sessionId = tagId(brief.sessionId, machine)
          const workspaceId = tagId(brief.workspaceId, machine)
          return { ...brief, id: tagId(brief.id, machine), sessionId, workspaceId,
            url: `${base}/?workspace=${encodeURIComponent(workspaceId || '')}&session=${encodeURIComponent(sessionId || '')}` }
        }) }))
      return { ...state, topics }
    }
    const primary = scope || self
    const others = (self ? machines : [null, ...machines]).filter(machine => machine !== primary)
    const [selected, remotes] = await Promise.all([
      topicsFor(primary), Promise.allSettled(others.map(topicsFor)),
    ])
    return { ...selected, topics: [...selected.topics, ...remotes.filter(result => result.status === 'fulfilled').flatMap(result => result.value.topics)],
      remoteError: remotes.some(result => result.status === 'rejected') ? 'Some servers are unavailable. Their briefs will appear when they reconnect.' : null }
  },
  requestBriefing: async () => post(at(scope || (await loadMachines()).self, '/api/briefing')),
  requestBriefingPrune: async previousJobId => {
    await post(at(scope || (await loadMachines()).self, '/api/briefing/prune'), { previousJobId })
    return apiForMachine(scope).getBriefing()
  },
  acknowledgeBriefing: (briefIds, kind) => {
    const groups = new Map()
    for (const value of briefIds) {
      const { id, machine } = splitId(value)
      if (!groups.has(machine)) groups.set(machine, [])
      groups.get(machine).push(id)
    }
    return Promise.all([...groups].map(([machine, ids]) => post(at(machine, '/api/briefing/acknowledge'), { briefIds: ids, kind })))
  },
  loadMachines,
  getRemotes: () => fetch(at(null, '/api/remotes'), { cache: 'no-store' }).then(json),
  getPeers: () => distributed(scope, 'peers'),
  getPeerStatus: () => distributed(scope, 'status'),
  enrollPeer: ({ peerId, endpoint, credential }) => distributed(scope, 'peers', 'POST', { peerId, endpoint, credential }),
  setPeerCredential: (peerId, credential) => distributed(scope, `${peerPath(peerId)}/credential`, 'POST', { credential }),
  rotatePeerCredential: (peerId, credential) => distributed(scope, `${peerPath(peerId)}/rotate`, 'POST', { credential }),
  revokePeer: peerId => distributed(scope, peerPath(peerId), 'DELETE'),
  registerPeerWorkspace: localWorkspaceId => distributed(scope, 'workspaces', 'POST', { registerOnly: true, localWorkspaceId }),
  exportPeerWorkspace: mapping => distributed(scope, 'workspaces', 'POST', mapping),
  disablePeerWorkspace: alias => distributed(scope, `workspaces/${encodeURIComponent(alias)}`, 'DELETE'),
  setPeerTarget: target => distributed(scope, 'targets', 'POST', target),
  getRemoteQuestions: sessionId => mirroredQuestions(sessionId),
  answerRemoteQuestion: mirroredQuestions,
  lookupLan: address => post(at(null, '/api/discovery/lan'), { address }),
  lanSearchUrl: () => at(null, '/api/discovery/lan/search'),
  setRemotes: async (config) => {
    const result = await send('PUT', at(null, '/api/remotes'), config).then(json)
    machinesRequest = null
    lastRoutes = null
    window.dispatchEvent(new Event('pyroh:remotes-changed'))
    return result
  },
  machineOf: (id) => splitId(id).machine,
  adoptTerminalView: (view, sessionId, workspaceId) => {
    const session = splitId(sessionId)
    const workspace = splitId(workspaceId)
    if (!session.id || !workspace.id || session.machine !== workspace.machine
      || view.sessionId !== session.id || view.workspaceId !== workspace.id) return null
    return { ...view, resourceId: tagId(view.resourceId, session.machine), sessionId, workspaceId }
  },
  // Tags a record streamed from `sessionId`'s machine (SSE payloads).
  adoptSession: (sessionId, session) => tagSession(session, splitId(sessionId).machine),
  adoptSubmission: (sessionId, submission) => tagSubmission(submission, splitId(sessionId).machine),
  getProviders: (workspaceId) => fetch(at(workspaceId ? splitId(workspaceId).machine : scope, '/api/providers'), { cache: 'no-store' }).then(json),
  cachedSessionDefaults: () => sessionDefaults.get(defaultsScope(scope))?.config,
  preloadSessionDefaults: () => loadSessionDefaults(scope, true),
  getSessionDefaults: workspaceId => loadSessionDefaults(workspaceId ? splitId(workspaceId).machine : scope),
  saveSessionDefaults: ({ harness, external }, workspaceId) => {
    const machine = workspaceId ? splitId(workspaceId).machine : scope
    return send('PUT', at(machine, '/api/session-defaults'), { harness, external }).then(json)
      .then(saved => cacheSessionDefaults(machine, saved))
  },
  saveWorkspaceSessionDefaults: (workspaceId, provider, preset) => {
    const { id, machine } = splitId(workspaceId)
    return send('PATCH', at(machine, `/api/workspaces/${encodeURIComponent(id)}/session-defaults`), { provider, preset }).then(json)
      .then(saved => cacheSessionDefaults(machine, saved))
  },
  getModeReport: async (workspaceId, mode, groupId, { signal } = {}) => {
    const workspace = splitId(workspaceId)
    const group = splitId(groupId)
    if ((group.machine && group.machine !== workspace.machine) || !/^[a-z][a-z0-9_-]{0,63}$/.test(mode)
      || !/^[0-9a-f-]{36}$/i.test(group.id)) throw new Error('Invalid report target')
    const path = `/api/workspaces/${encodeURIComponent(workspace.id)}/modes/${encodeURIComponent(mode)}/reports/${encodeURIComponent(group.id)}`
    const { report } = await fetch(at(workspace.machine, path), { signal, cache: 'no-store' }).then(json)
    if (report && (report.version !== 1 || report.workspaceId !== workspace.id
      || report.mode !== mode || report.groupId !== group.id.toLowerCase())) {
      throw Object.assign(new Error('Incompatible report'), { status: 409 })
    }
    return { report }
  },
  getCouncilConfig: (workspaceId, { signal } = {}) =>
    fetch(at(splitId(workspaceId).machine, '/api/council/config'), { signal, cache: 'no-store' }).then(json),
  saveCouncilConfig: (workspaceId, config) =>
    send('PUT', at(splitId(workspaceId).machine, '/api/council/config'), config).then(json),
  startCouncil: (body) => {
    const { id, machine } = splitId(body.workspaceId)
    return post(at(machine, '/api/council/runs'), { ...body, workspaceId: id })
      .then(data => ({ run: tagCouncil(data.run, machine) }))
  },
  listCouncilRuns: (workspaceId, { signal } = {}) => {
    const { id, machine } = splitId(workspaceId)
    return fetch(at(machine, `/api/council/runs?${new URLSearchParams({ workspaceId: id })}`), { signal, cache: 'no-store' })
      .then(json).then(data => ({ runs: data.runs.map(run => tagCouncil(run, machine)) }))
  },
  getCouncilHistory: (workspaceId, offset = 0, { signal } = {}) => {
    const { id, machine } = splitId(workspaceId)
    const query = new URLSearchParams({ workspaceId: id, offset })
    return fetch(at(machine, `/api/council/history?${query}`), { signal, cache: 'no-store' }).then(json)
  },
  getCouncilRun: (runId, { signal } = {}) => {
    const { id, machine } = splitId(runId)
    return fetch(at(machine, `/api/council/runs/${encodeURIComponent(id)}`), { signal, cache: 'no-store' })
      .then(json).then(data => ({ run: tagCouncil(data.run, machine) }))
  },
  stopCouncilRun: (runId) => {
    const { id, machine } = splitId(runId)
    return post(at(machine, `/api/council/runs/${encodeURIComponent(id)}/stop`))
      .then(data => ({ run: tagCouncil(data.run, machine) }))
  },
  retryCouncilRun: (runId, body) => {
    const { id, machine } = splitId(runId)
    return post(at(machine, `/api/council/runs/${encodeURIComponent(id)}/retry`), body)
      .then(data => ({ run: tagCouncil(data.run, machine) }))
  },
  getVisionModeSettings: (workspaceId, { signal } = {}) =>
    fetch(at(splitId(workspaceId).machine, '/api/vision-mode/settings'), { signal, cache: 'no-store' }).then(json),
  saveVisionModeSettings: (workspaceId, settings) =>
    send('PUT', at(splitId(workspaceId).machine, '/api/vision-mode/settings'), settings).then(json),
  startVisionMode: (body) => {
    const { id, machine } = splitId(body.workspaceId)
    return post(at(machine, '/api/vision-mode/runs'), { ...body, workspaceId: id })
      .then(data => ({ run: tagVisionMode(data.run, machine) }))
  },
  listVisionModeRuns: (workspaceId, { signal } = {}) => {
    const { id, machine } = splitId(workspaceId)
    return fetch(at(machine, `/api/vision-mode/runs?${new URLSearchParams({ workspaceId: id })}`), { signal, cache: 'no-store' })
      .then(json).then(data => ({ runs: data.runs.map(run => tagVisionMode(run, machine)), documents: data.documents || [] }))
  },
  getVisionModeRun: (runId, { signal } = {}) => {
    const { id, machine } = splitId(runId)
    return fetch(at(machine, `/api/vision-mode/runs/${encodeURIComponent(id)}`), { signal, cache: 'no-store' })
      .then(json).then(data => ({ run: tagVisionMode(data.run, machine) }))
  },
  stopVisionModeRun: (runId) => {
    const { id, machine } = splitId(runId)
    return post(at(machine, `/api/vision-mode/runs/${encodeURIComponent(id)}/stop`))
      .then(data => ({ run: tagVisionMode(data.run, machine) }))
  },
  retryVisionModeRun: (runId, body) => {
    const { id, machine } = splitId(runId)
    return post(at(machine, `/api/vision-mode/runs/${encodeURIComponent(id)}/retry`), body)
      .then(data => ({ run: tagVisionMode(data.run, machine) }))
  },
  resumeVisionModeRun: (runId, workspaceId, token) => {
    const { id, machine } = splitId(workspaceId)
    return post(at(machine, `/api/vision-mode/runs/${encodeURIComponent(splitId(runId).id)}/resume`), { workspaceId: id, token })
      .then(data => ({ run: tagVisionMode(data.run, machine) }))
  },
  answerVisionModeRun: (runId, answer) => {
    const { id, machine } = splitId(runId)
    return post(at(machine, `/api/vision-mode/runs/${encodeURIComponent(id)}/answer`), { answer })
      .then(data => ({ run: tagVisionMode(data.run, machine) }))
  },
  getPromptTriggers: () => fetch(at(scope, '/api/prompt-triggers')).then(json),
  evaluatePrompt: (sessionId, body, { signal } = {}) => {
    const { id, machine } = splitId(sessionId)
    return fetch(at(machine, `/api/sessions/${encodeURIComponent(id)}/prompt-evaluation`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    }).then(json)
  },
  getUiSettings: options => getUiSettings(scope, options),
  getConfig: () => fetch(at(scope, '/api/config')).then(json),
  setUiSettings: (patch) => {
    const uiSettingsSave = (settingsSaves.get(scope) || Promise.resolve())
      .catch(() => {})
      .then(() => fetch(at(scope, '/api/ui'), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
        keepalive: true,
      }).then(json))
    settingsSaves.set(scope, uiSettingsSave)
    return uiSettingsSave
  },
  listWorkDir: (path, machine = null, signal) =>
    fetch(at(machine, `/api/workdir${path ? `?path=${encodeURIComponent(path)}` : ''}`), {
      cache: 'no-store',
      signal,
    }).then(json),
  listWorkspaces: async (snapshot) => {
    const routes = snapshot || await loadMachines()
    const lists = await eachMachine(async (machine) => {
      const { workspaces } = await fetch(at(machine, '/api/workspaces'), {
        cache: 'no-store',
        signal: machine && machine !== routes.self ? AbortSignal.timeout(2000) : undefined,
      }).then(json)
      return { machine, workspaces: workspaces.map(workspace => tagWorkspace(workspace, machine)) }
    }, routes)
    return { workspaces: lists.flatMap(list => list.workspaces), available: lists.map(list => list.machine) }
  },
  createWorkspace: ({ machine = null, ...payload }) =>
    post(at(machine, '/api/workspaces'), payload)
      .then((data) => ({ ...data, workspace: tagWorkspace(data.workspace, machine) })),
  updateWorkspace: (workspaceId, { name, cwd, favorite }) => {
    const { id, machine } = splitId(workspaceId)
    return send('PATCH', at(machine, `/api/workspaces/${encodeURIComponent(id)}`), { name, cwd, favorite })
      .then(json)
      .then((data) => ({ ...data, workspace: tagWorkspace(data.workspace, machine) }))
  },
  setWorkspaceDeleted: (workspaceId, deleted) => {
    const { id, machine } = splitId(workspaceId)
    return send('PATCH', at(machine, `/api/workspaces/${encodeURIComponent(id)}`), { deleted })
      .then(json)
      .then((data) => ({ ...data, workspace: tagWorkspace(data.workspace, machine) }))
  },
  getWorkspaceDeployments: (workspaceId, { signal } = {}) => {
    const { id, machine } = splitId(workspaceId)
    return fetch(at(machine, `/api/workspaces/${encodeURIComponent(id)}/deployments`), { signal, cache: 'no-store' }).then(json)
  },
  // Allowed modes and panels; global scope when there is no workspace.
  getRegistry: (workspaceId, { signal } = {}) => {
    if (!workspaceId) return fetch(at(scope, '/api/registry'), { signal }).then(json)
    const { id, machine } = splitId(workspaceId)
    return fetch(at(machine, `/api/workspaces/${encodeURIComponent(id)}/registry`), { signal }).then(json)
  },
  // Allowed modes offered on one surface, such as kanban-epic.
  listDiagrams: (workspaceId, signal) =>
    fetch(diagramsUrl(workspaceId), { signal, cache: 'no-store' }).then(json),
  getDiagram: (workspaceId, id, signal) =>
    fetch(diagramsUrl(workspaceId, id), { signal, cache: 'no-store' }).then(json),
  saveDiagram: (workspaceId, id, data) =>
    send(id ? 'PUT' : 'POST', diagramsUrl(workspaceId, id), data).then(json),
  deleteDiagram: (workspaceId, id, revision) =>
    fetch(`${diagramsUrl(workspaceId, id)}?revision=${encodeURIComponent(revision)}`, { method: 'DELETE' }).then(empty),
  getModes: (workspaceId, { surface, signal } = {}) => {
    const { id, machine } = splitId(workspaceId)
    const query = surface ? `?${new URLSearchParams({ surface })}` : ''
    return fetch(at(machine, `/api/workspaces/${encodeURIComponent(id)}/modes${query}`), { signal }).then(json)
  },
  listPromptAutomations: ({ signal } = {}) => fetch(at(scope, '/api/prompt-automations'), { signal, cache: 'no-store' }).then(json),
  savePromptAutomation: (rule) => send('PUT', at(scope, `/api/prompt-automations/${encodeURIComponent(rule.id)}`), rule).then(json),
  deletePromptAutomation: (id) => fetch(at(scope, `/api/prompt-automations/${encodeURIComponent(id)}`), { method: 'DELETE' }).then(json),
  listPromptAutomationExecutions: ({ signal } = {}) => fetch(at(scope, '/api/prompt-automations/executions'), { signal, cache: 'no-store' }).then(json),
  // Built-in prompt templates with the vars each one interpolates.
  listPrompts: ({ signal, provider, model, mode } = {}) => {
    const params = new URLSearchParams()
    if (provider) params.set('provider', provider)
    if (model) params.set('model', model)
    if (model && mode) params.set('mode', mode)
    const query = params.size ? `?${params}` : ''
    return fetch(at(scope, `/api/prompts${query}`), { signal }).then(json)
  },
  // Saves or resets the selected scope's template and incoming-message targets.
  updatePrompt: (id, template, { provider, model, mode } = {}, messageTypes, includeOnce, triggerConditions, includeOncePerReference) => {
    const params = new URLSearchParams()
    if (provider) params.set('provider', provider)
    if (model) params.set('model', model)
    if (model && mode) params.set('mode', mode)
    const query = params.size ? `?${params}` : ''
    const payload = { template }
    if (template !== null && messageTypes !== undefined) payload.messageTypes = messageTypes
    if (template !== null && includeOnce !== undefined) payload.includeOnce = includeOnce
    if (template !== null && includeOncePerReference !== undefined) payload.includeOncePerReference = includeOncePerReference
    if (template !== null && triggerConditions !== undefined) payload.triggerConditions = triggerConditions
    return send('PUT', at(scope, `/api/prompts/${encodeURIComponent(id)}${query}`), payload).then(json)
  },

  setBundledPluginEnabled: (workspaceId, name, enabled) => {
    const { id, machine } = splitId(workspaceId)
    return send('PATCH', at(machine, `/api/workspaces/${encodeURIComponent(id)}/registry/bundled/${encodeURIComponent(name)}`), { enabled }).then(json)
  },

  // Every registry entry with its decision; global scope when there is no workspace.
  explainRegistry: (workspaceId, { provider } = {}, { signal } = {}) => {
    const query = provider ? `?${new URLSearchParams({ provider })}` : ''
    if (!workspaceId) return fetch(at(scope, `/api/registry/explain${query}`), { signal }).then(json)
    const { id, machine } = splitId(workspaceId)
    return fetch(at(machine, `/api/workspaces/${encodeURIComponent(id)}/registry/explain${query}`), { signal }).then(json)
  },
  listSessions: async (workspaceId, includeArchived = false, { orderBy, order, limit, active, includeAttached, fields, signal } = {}) => {
    const query = new URLSearchParams({ includeArchived: String(includeArchived) })
    if (orderBy !== undefined) query.set('orderBy', orderBy)
    if (order !== undefined) query.set('order', order)
    if (limit !== undefined) query.set('limit', String(limit))
    if (active !== undefined) query.set('active', String(active))
    if (workspaceId) {
      const { id, machine } = splitId(workspaceId)
      if (includeAttached) query.set('includeAttached', 'true')
      if (fields === 'sidebar') query.set('fields', fields)
      const path = `/api/workspaces/${encodeURIComponent(id)}/sessions`
      const data = await fetch(at(machine, `${path}?${query}`), { signal }).then(json)
      return { ...data, sessions: data.sessions.map(session => tagSession(session, machine)) }
    }
    if (fields === 'jobs') query.set('fields', fields)
    const lists = await eachMachine(async (machine) => {
      const { sessions } = await fetch(at(machine, `/api/sessions?${query}`), { signal }).then(json)
      return sessions.map((session) => tagSession(session, machine))
    })
    if (lists.length === 1) return { sessions: lists[0] }
    return { sessions: sortSessions(lists.flat(), { orderBy, order, limit, fields }) }
  },
  createSession: ({ workspaceId, ...payload }) => {
    const { id, machine } = splitId(workspaceId)
    return post(at(machine, `/api/workspaces/${encodeURIComponent(id)}/sessions`), { defaultsContext: 'harness', ...payload })
      .then((data) => ({ ...data, session: tagSession(data.session, machine) }))
  },
  aiArchiveSessions: workspaceId => {
    const { id, machine } = splitId(workspaceId)
    return fetch(at(machine, `/api/workspaces/${encodeURIComponent(id)}/ai-archive`), { method: 'POST' }).then(json)
  },
  setSessionArchived: (id, archived) => patchSession(id, { archived }),
  markComposerStarted: id => patchSession(id, { composerStarted: true }),
  setSessionName: (id, name) => patchSession(id, { name }),
  updateRunAfter: (id, { prompt, revision }) => patchSession(id, { prompt, revision: revision ?? null }, '/run-after'),
  setSessionPinned: (id, pinned) => patchSession(id, { pinned }),
  getSession: (id, { signal } = {}) => {
    const { machine, url } = sessionUrl(id)
    return fetch(url, { signal }).then(json).then((data) => ({ ...data, session: tagSession(data.session, machine) }))
  },
  plan: (id, prompt, { speechToText } = {}) => sessionPost(id, '/plan', { prompt, speechToText }),
  inputCommand: (id, prompt) => sessionPost(id, '/commands', { prompt }),
  uploadSessionImage: (id, image) => sessionPost(id, '/images', image),
  sessionImageUrl: (sessionId, image) => {
    const { machine } = splitId(sessionId)
    const owner = tagId(image.sessionId || splitId(sessionId).id, machine)
    return sessionUrl(owner, `/images/${encodeURIComponent(image.id)}`).url
  },
  getSubmission: (sessionId, id, { signal } = {}) => {
    const { machine, url } = sessionUrl(sessionId, `/submissions/${encodeURIComponent(id)}`)
    return fetch(url, { signal, cache: 'no-store' }).then(json).then(({ submission }) => tagSubmission(submission, machine))
  },
  submitPrompt: (sessionId, request, { signal } = {}) => {
    const { machine, url } = sessionUrl(sessionId, '/submissions')
    const body = {
      ...request,
      ...(request.runAfterSessionId ? { runAfterSessionId: splitId(request.runAfterSessionId).id } : {}),
    }
    return post(url, body, signal).then(({ submission }) => ({ submission: tagSubmission(submission, machine) }))
  },
  run: (id, { prompt, images, mode, provider, model, codex, grok, claude, runAfterSessionId, kanbanTask, speechToText }) => sessionPost(id, '/run', {
    ...(kanbanTask ? { kanbanTask } : {}),
    prompt,
    speechToText,
    images,
    mode,
    provider,
    model,
    ...(codex ? { codex } : {}),
    ...(grok ? { grok } : {}),
    ...(claude ? { claude } : {}),
    ...(runAfterSessionId ? { runAfterSessionId: splitId(runAfterSessionId).id } : {}),
  }),
  decompose: (id, prompt, { speechToText } = {}) => sessionPost(id, '/decompose', { prompt, speechToText }),
  resume: (id, { prompt, mode, images } = {}) => sessionPost(id, '/resume', { prompt, mode, images }),
  pause: (id) => sessionPost(id, '/pause'),
  stop: (id) => sessionPost(id, '/stop'),
  steer: (id, prompt, { images } = {}) => sessionPost(id, '/steer', { prompt, images }),
  queueMessage: (id, { prompt, mode, images }) => sessionPost(id, '/queue', { prompt, mode, images }),
  sendQueuedMessage: (id, messageId) => sessionPost(id, `/queue/${encodeURIComponent(messageId)}/send`),
  removeQueuedMessage: (id, messageId) => fetch(sessionUrl(id, `/queue/${encodeURIComponent(messageId)}`).url, {
    method: 'DELETE',
  }).then(empty),
  answerQuestion: (id, qid, answer, { signal } = {}) => sessionPost(id, `/questions/${qid}/answer`, { answer }, signal),
  getLog: (id, { signal } = {}) =>
    fetch(sessionUrl(id, '/log').url, { signal }).then((res) => res.ok ? res.text() : json(res)),
  eventsUrl: (id) => sessionUrl(id, '/events').url,
  listCheckpoints: async ({ signal } = {}) => {
    const { checkpoints } = await fetch(at(scope, '/api/analytics/checkpoints'), { signal, cache: 'no-store' }).then(json)
    return { checkpoints: checkpoints.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) }
  },
  getToolStats: (params = {}, { signal } = {}) => {
    const query = new URLSearchParams()
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') query.set(key, String(value))
    })
    if (params.workspace) query.set('workspace', splitId(params.workspace).id)
    return fetch(at(scope, `/api/analytics/tool-calls?${query}`), { signal }).then(json)
  },
  listMemories: (params = {}, { signal } = {}) => {
    const query = new URLSearchParams()
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') query.set(key, String(value))
    })
    return fetch(at(scope, `/api/memory/memories?${query}`), { signal }).then(json)
  },
  getMemory: (id) => fetch(at(scope, `/api/memory/memories/${encodeURIComponent(id)}`)).then(json),
  createMemory: (memory) => post(at(scope, '/api/memory/memories'), memory),
  updateMemory: (id, patch) => send('PATCH', at(scope, `/api/memory/memories/${encodeURIComponent(id)}`), patch).then(json),
  deleteMemory: (id) => fetch(at(scope, `/api/memory/memories/${encodeURIComponent(id)}`), { method: 'DELETE' }).then(empty),
  listNoteFiles: () => fetch(at(scope, '/api/notepad/files')).then(json),
  createNoteFile: (name) => post(at(scope, '/api/notepad/files'), { name }),
  renameNoteFile: (file, displayName) => send('PATCH', at(scope, '/api/notepad/files'), { file, displayName }).then(json),
  deleteNoteFile: (file) => send('DELETE', at(scope, '/api/notepad/files'), { file }).then(empty),
  getNote: (file) => fetch(at(scope, `/api/notepad${file === undefined ? '' : `?file=${encodeURIComponent(file)}`}`)).then(json),
  saveNote: (text, file) => send('PUT', at(scope, `/api/notepad${file === undefined ? '' : `?file=${encodeURIComponent(file)}`}`), { text }).then(json),
  getCodeStats: (workspace, { signal } = {}) => {
    const target = fsTarget(workspace)
    return fetch(at(target.machine, `/api/analytics/code-stats?${target.query({})}`), { signal }).then(json)
  },
  fsSearch: (workspace, query, { signal } = {}) => {
    const target = fsTarget(workspace)
    return fetch(at(target.machine, `/api/editor/search?${target.query({ q: query })}`), { signal }).then(json)
  },
  fsList: (workspace, path = '') => {
    const target = fsTarget(workspace)
    return fetch(at(target.machine, `/api/editor/list?${target.query({ path })}`)).then(json)
  },
  fsRead: (workspace, path) => {
    const target = fsTarget(workspace)
    return fetch(at(target.machine, `/api/editor/file?${target.query({ path })}`)).then(json)
  },
  fsMessageFiles: (workspace, text, { signal } = {}) => {
    const target = fsTarget(workspace)
    return fetch(at(target.machine, '/api/editor/message-files'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(target.body({ text })),
      signal,
    }).then(json)
  },
  fsRawUrl: (workspace, path) => {
    const target = fsTarget(workspace)
    return at(target.machine, `/api/editor/raw?${target.query({ path })}`)
  },
  fsWrite: (workspace, path, content, mtime) => {
    const target = fsTarget(workspace)
    return send('PUT', at(target.machine, '/api/editor/file'),
      target.body(mtime == null ? { path, content } : { path, content, mtime })).then(json)
  },
  fsCreateFile: (workspace, path) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/editor/file'), target.body({ path }))
  },
  fsUpload: async (workspace, path, file, { signal, onProgress } = {}) => {
    const target = fsTarget(workspace)
    const url = at(target.machine, '/api/editor/uploads')
    const { uploadId } = await post(url, target.body({ path, name: file.name, size: file.size }), signal)
    const session = `${url}/${encodeURIComponent(uploadId)}`
    let offset = 0
    let percent = 0
    try {
      // An empty file still needs one request to publish it.
      do {
        const end = Math.min(offset + EDITOR_CHUNK_BYTES, file.size)
        const result = await fetch(`${session}?offset=${offset}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          signal,
          body: file.slice(offset, end),
        }).then(json)
        if (result.offset !== end || result.complete !== (end === file.size)) {
          throw new Error('The server did not confirm the expected file size.')
        }
        offset = end
        const next = result.complete ? 100 : Math.floor(offset / file.size * 100)
        if (next !== percent) onProgress?.(next)
        percent = next
      } while (offset < file.size)
    } catch (err) {
      fetch(session, { method: 'DELETE', keepalive: true }).catch(() => {})
      throw err
    }
  },
  fsCreateDir: (workspace, path) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/editor/dir'), target.body({ path }))
  },
  fsRename: (workspace, from, to) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/editor/rename'), target.body({ from, to }))
  },
  fsDelete: (workspace, path) => {
    const target = fsTarget(workspace)
    return fetch(at(target.machine, `/api/editor?${target.query({ path })}`), { method: 'DELETE' }).then(empty)
  },
  listTerminals: (workspace, options) => listTerminalItems('', 'terminals', tagTerminal, workspace, options),
  getPreparedTerminal: (terminalId, workspaceId, sessionId, { signal } = {}) => {
    const { id, machine } = splitId(terminalId)
    const query = new URLSearchParams({ workspace: splitId(workspaceId).id, session: splitId(sessionId).id })
    return fetch(at(machine, `/api/terminal/${encodeURIComponent(id)}?${query}`), { signal, cache: 'no-store' })
      .then(json)
      .then((data) => ({ ...data, terminal: tagTerminal(data.terminal, machine) }))
  },
  runPreparedTerminal: (terminalId, workspaceId, sessionId, command) => {
    const { id, machine } = splitId(terminalId)
    return post(at(machine, `/api/terminal/${encodeURIComponent(id)}/run`), {
      workspace: splitId(workspaceId).id,
      session: splitId(sessionId).id,
      command,
    }).then((data) => ({ ...data, terminal: tagTerminal(data.terminal, machine) }))
  },
  listTerminalGroups: (workspace, options) => listTerminalItems('/groups', 'groups', tagGroup, workspace, options),
  createTerminalGroup: (workspace, { name } = {}) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/terminal/groups'), target.body(name ? { name } : {}))
      .then((data) => ({ ...data, group: tagGroup(data.group, target.machine) }))
  },
  createTerminal: (workspace, { cols, rows, groupId } = {}) => {
    const target = fsTarget(workspace)
    const group = splitId(groupId).id
    return post(at(target.machine, '/api/terminal'), target.body(group ? { cols, rows, groupId: group } : { cols, rows }))
      .then((data) => ({ ...data, terminal: tagTerminal(data.terminal, target.machine) }))
  },
  renameTerminal: (terminalId, name) => {
    const { id, machine } = splitId(terminalId)
    return send('PATCH', at(machine, `/api/terminal/${encodeURIComponent(id)}`), { name })
      .then(json)
      .then((data) => ({ ...data, terminal: tagTerminal(data.terminal, machine) }))
  },
  setTerminalGroup: (terminalId, groupId) => {
    const { id, machine } = splitId(terminalId)
    const group = groupId ? splitId(groupId).id : groupId
    return send('PATCH', at(machine, `/api/terminal/${encodeURIComponent(id)}`), { groupId: group })
      .then(json)
      .then((data) => ({ ...data, terminal: tagTerminal(data.terminal, machine) }))
  },
  killTerminal: (terminalId) => {
    const { id, machine } = splitId(terminalId)
    return fetch(at(machine, `/api/terminal/${encodeURIComponent(id)}`), { method: 'DELETE' }).then(empty)
  },
  getTerminalStartup: () => fetch(at(scope, '/api/terminal/startup'), { cache: 'no-store' }).then(json),
  saveTerminalStartup: (text) => send('PUT', at(scope, '/api/terminal/startup'), { text }).then(json),
  gitStatus: (workspace, { signal } = {}) => {
    const target = fsTarget(workspace)
    return fetch(at(target.machine, `/api/git/status?${target.query({})}`), { signal }).then(json)
  },
  gitBranches: (workspace) => {
    const target = fsTarget(workspace)
    return fetch(at(target.machine, `/api/git/branches?${target.query({})}`)).then(json)
  },
  gitLog: (workspace, limit = 30) => {
    const target = fsTarget(workspace)
    return fetch(at(target.machine, `/api/git/log?${target.query({ limit })}`)).then(json)
  },
  gitCommitFiles: (workspace, commit, { signal } = {}) => {
    const target = fsTarget(workspace)
    return fetch(at(target.machine, `/api/git/commit?${target.query({ commit })}`), { signal }).then(json)
  },
  gitDiff: (workspace, { path, origPath, staged, commit }, { signal } = {}) => {
    const target = fsTarget(workspace)
    const query = target.query({ path, origPath: origPath || '', staged: staged ? '1' : '', commit: commit || '' })
    return fetch(at(target.machine, `/api/git/diff?${query}`), { signal }).then(json)
  },
  gitCheckout: (workspace, branch, { create = false, startPoint, prBranch } = {}) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/git/checkout'), target.body({ branch, create, startPoint: startPoint || undefined, prBranch }))
  },
  gitStage: (workspace, paths) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/git/stage'), target.body({ paths }))
  },
  gitUnstage: (workspace, paths) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/git/unstage'), target.body({ paths }))
  },
  gitDiscard: (workspace, paths) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/git/discard'), target.body({ paths }))
  },
  gitCommit: (workspace, { message, amend = false }) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/git/commit'), target.body({ message, amend }))
  },
  gitPush: (workspace, { force = false } = {}) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/git/push'), target.body({ force }))
  },
  gitPull: (workspace, { strategy } = {}) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/git/pull'), target.body({ strategy }))
  },
  gitMerge: (workspace, branch) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/git/merge'), target.body({ branch }))
  },
  gitRebase: (workspace) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/git/rebase'), target.body({}))
  },
  gitFetch: (workspace) => {
    const target = fsTarget(workspace)
    return post(at(target.machine, '/api/git/fetch'), target.body({}))
  },
  terminalSocketUrl: (terminalId) => {
    const { id, machine } = splitId(terminalId)
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    return `${proto}//${location.host}${at(machine, `/api/terminal/${encodeURIComponent(id)}/socket`)}`
  },
})

// Keep callbacks stable for recordings, playback and delayed writes.
const clients = new Map()
const settingsSaves = new Map()

const apiForMachine = machine => {
  if (!clients.has(machine)) clients.set(machine, createApi(machine))
  return clients.get(machine)
}

export const apiFor = id => apiForMachine(splitId(id).machine)

const api = apiFor(null)
export default api
