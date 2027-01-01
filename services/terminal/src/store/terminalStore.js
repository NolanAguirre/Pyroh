const path = require('path')
const { resolveRoot, resolvePreparedCwd, findWorkspaceId } = require('./workspaceRoot')
const paths = require('./paths')
const startup = require('./startup')
const { readJson, writeJson } = require('./jsonFile')
const { createPreparedHistory } = require('./preparedHistory')
const { requestTerminalName } = require('../categorizer')
const hostClient = require('../hostClient')

const MAX_NAME = 100
const MAX_GROUP = 64
const MAX_COMMAND = 1000
const SOCKET_OPEN = 1
const CLOSE_GOING_AWAY = 1001
const CLOSE_UNAVAILABLE = 1011
const CLOSE_NOT_FOUND = 4404
const PASTE_MARKER = /\x1b\[20[01]~/g
const TRIVIAL_COMMAND = /^(cd|ls|ll|la|l|pwd|clear|reset|exit|history)(\s|$)/
const COMMAND_CHAIN = /[;&|]/
const DEFAULT_NAME = /^Terminal (\d+)$/
const PREPARED_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

const httpError = (httpStatus, message) => Object.assign(new Error(message), { httpStatus })

const workspaceKey = (workspace) =>
  workspace === undefined || workspace === null || workspace === '' ? null : String(workspace)

const send = (socket, message) => {
  if (socket.readyState === SOCKET_OPEN) socket.send(JSON.stringify(message))
}

// Maps pty host failures onto HTTP errors.
const hostRequest = async (type, payload, request = hostClient.request) => {
  try {
    return await request(type, payload)
  } catch (err) {
    if (err && err.code === 'not_found') throw httpError(404, 'Terminal not found')
    throw httpError(503, err && err.message ? err.message : 'pty host unavailable')
  }
}

const requirePreparedHost = async () => {
  try {
    return await hostClient.requireCapabilities(['prepare', 'runPrepared'], { allowLegacyPrepared: true })
  } catch (err) {
    throw httpError(503, err.message)
  }
}

// Rebuilds the line typed at the prompt from raw input. Any control key the
// shell handles itself (history, completion, cursor movement) makes the line
// unknowable until the next submit.
const createInputLine = () => {
  const data = Object.create(null)
  data.text = ''
  data.known = true

  const reset = () => {
    data.text = ''
    data.known = true
  }

  const feed = (chunk) => {
    const submitted = []
    for (const char of chunk.replace(PASTE_MARKER, '')) {
      if (char === '\r' || char === '\n') {
        const line = data.text.trim()
        if (data.known && line) submitted.push(line)
        reset()
      } else if (char === '\x03' || char === '\x15') {
        reset()
      } else if (char === '\x7f' || char === '\b') {
        data.text = data.text.slice(0, -1)
      } else if (char < ' ') {
        data.known = false
      } else if (data.text.length < MAX_COMMAND) {
        data.text += char
      }
    }
    return submitted
  }

  return { feed }
}

const isNameable = (command) => !TRIVIAL_COMMAND.test(command) || COMMAND_CHAIN.test(command)

const createTerminalStore = () => {
  const data = Object.create(null)
  const history = createPreparedHistory()
  data.terminals = new Map()
  data.counters = new Map()
  data.stopping = false
  data.ready = false
  data.synced = false
  data.startupRun = Promise.resolve([])
  data.preparing = new Map()

  const nextName = (workspaceId) => {
    const key = workspaceId || ''
    const n = (data.counters.get(key) || 0) + 1
    data.counters.set(key, n)
    return `Terminal ${n}`
  }

  const normalizeGroupId = (value) => {
    if (value == null || value === '') return null
    if (typeof value !== 'string') throw httpError(400, 'groupId must be a string')
    const next = value.trim().slice(0, MAX_GROUP)
    return next || null
  }

  const readMeta = (entry, meta = readJson(paths.terminalMetaFile(entry.id), null)) => {
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      if (typeof meta.name === 'string') {
        const name = meta.name.trim().slice(0, MAX_NAME)
        if (name) entry.name = name
      }
      entry.nameSource = meta.nameSource === 'manual' || meta.nameSource === 'auto' ? meta.nameSource : null
      if (typeof meta.groupId === 'string') {
        const groupId = meta.groupId.trim().slice(0, MAX_GROUP)
        entry.groupId = groupId || null
      } else {
        entry.groupId = null
      }
      entry.startup = typeof meta.startup === 'string' && meta.startup ? meta.startup : null
      entry.sessionId = meta.sessionId || null
      entry.preparedCommand = meta.preparedCommand ?? null
      entry.preparedState = meta.preparedState || null
      entry.preparedError = meta.preparedError || null
      entry.preparedClosed = meta.preparedClosed === true
    }
    return entry
  }

  const writeMeta = (id, patch) => {
    const file = paths.terminalMetaFile(id)
    const current = readJson(file, {})
    const meta = current && typeof current === 'object' && !Array.isArray(current) ? current : {}
    const next = { ...meta, ...patch }
    if (next.groupId == null) delete next.groupId
    writeJson(file, next)
  }

  const toJSON = (entry) => {
    readMeta(entry)
    return {
      id: entry.id,
      workspaceId: entry.workspaceId,
      cwd: entry.cwd,
      name: entry.name,
      groupId: entry.groupId || null,
      cols: entry.cols,
      rows: entry.rows,
      clients: entry.clients.size,
      exited: entry.exited,
      exitCode: entry.exitCode,
      createdAt: entry.createdAt,
      sessionId: entry.sessionId || null,
      preparedCommand: entry.preparedCommand ?? null,
      preparedState: entry.preparedState || null,
      preparedError: entry.preparedError || null,
    }
  }

  const find = (id) => {
    const entry = data.terminals.get(id)
    if (!entry) throw httpError(404, 'Terminal not found')
    return entry
  }

  const broadcast = (entry, message) => {
    entry.clients.forEach((socket) => send(socket, message))
  }

  const fromHost = (summary) => ({
    id: summary.id,
    workspaceId: workspaceKey(summary.workspaceId),
    cwd: summary.cwd,
    name: null,
    nameSource: null,
    nameRequested: false,
    groupId: null,
    startup: null,
    input: createInputLine(),
    clients: new Set(),
    exited: summary.exited === true,
    exitCode: summary.exitCode == null ? null : summary.exitCode,
    createdAt: summary.createdAt,
    cols: summary.cols,
    rows: summary.rows,
    preparedState: summary.preparedState || null,
  })

  // An old card may outlive the host. Reading it must never start a shell.
  const savedCard = (id) => {
    if (!PREPARED_ID.test(id)) return null
    const meta = readJson(paths.terminalMetaFile(id))
    if (!meta?.preparationAttempted || !meta.workspaceId || !meta.sessionId ||
      !['pending', 'submitted'].includes(meta.preparedState) ||
      typeof meta.preparedCommand !== 'string' || typeof meta.cwd !== 'string' || !path.isAbsolute(meta.cwd)) return null
    const entry = readMeta(fromHost({ ...meta, id, exited: meta.preparedState === 'submitted' }), meta)
    entry.saved = true
    return entry
  }

  const submissionMessage = (entry) => ({ type: 'submitted', error: entry.preparedError || null })

  const replay = (entry, socket) => {
    const snapshot = history.read(entry.id)
    const command = entry.preparedCommand.replace(/\r?\n/g, '\r\n')
    const output = snapshot?.data || `$ ${command}\r\n[No output was saved for this terminal.]`
    const note = snapshot?.exited ? '' : '\r\n[The terminal host stopped. The command was not run again.]'
    send(socket, submissionMessage(entry))
    send(socket, { type: 'output', data: output + note })
    send(socket, { type: 'exit', code: snapshot?.exitCode ?? null })
    socket.close(1000, 'Saved terminal history')
  }

  const create = async ({ workspace, cols, rows, groupId, name, startup: startupKey, command } = {}) => {
    const workspaceId = workspaceKey(workspace)
    const cwd = await resolveRoot(workspace)
    const group = normalizeGroupId(groupId)
    const manualName = typeof name === 'string' ? name.trim().slice(0, MAX_NAME) : ''
    if (data.stopping) throw httpError(503, 'Terminal service is shutting down')
    const entry = fromHost(await hostRequest('create', { workspaceId, cwd, cols, rows }))
    entry.name = manualName || nextName(workspaceId)
    entry.nameSource = manualName ? 'manual' : null
    entry.nameRequested = Boolean(manualName)
    entry.groupId = group
    entry.startup = typeof startupKey === 'string' && startupKey ? startupKey : null
    try {
      const meta = { name: entry.name, groupId: entry.groupId }
      if (manualName) meta.nameSource = 'manual'
      if (entry.startup) meta.startup = entry.startup
      writeMeta(entry.id, meta)
    } catch (err) {
      hostClient.request('kill', { id: entry.id }).catch(() => {})
      throw err
    }
    data.terminals.set(entry.id, entry)
    const lines = typeof command === 'string' ? command.split(/\r?\n/).filter((line) => line.trim()) : []
    for (const line of lines) {
      await hostRequest('write', { id: entry.id, data: `${line}\r` })
    }
    return toJSON(entry)
  }

  const startupKeyOf = (workspaceId, name) => `${workspaceId}/${name}`

  const prepare = (ticket) => {
    const file = paths.terminalPreparationFile(ticket)
    if (data.preparing.has(ticket)) return data.preparing.get(ticket)
    const perform = async () => {
      if (data.stopping) throw httpError(503, 'Terminal service is shutting down')
      const request = readJson(file)
      if (!request) throw httpError(404, 'Preparation request not found')
      const { id, workspaceId, sessionId, command, name } = request
      const previous = readJson(paths.terminalMetaFile(id))
      if (previous?.preparedClosed) throw httpError(410, 'Prepared terminal was closed. Use a new retryKey for a new terminal')
      const preparedRequest = await requirePreparedHost()
      const summaries = await hostRequest('list', {}, preparedRequest)
      const existing = summaries.find(item => item.id === id)
      if (existing) {
        if (!previous?.preparedState || previous.workspaceId !== workspaceId || previous.sessionId !== sessionId ||
          existing.workspaceId !== workspaceId || existing.cwd !== previous.cwd ||
          !['pending', 'submitted'].includes(existing.preparedState) ||
          (previous.preparedState === 'pending' && existing.preparedState !== 'pending')) throw httpError(409, 'Prepared terminal metadata does not match the host')
        const entry = readMeta(data.terminals.get(id) || fromHost(existing))
        data.terminals.set(id, entry)
        return toJSON(entry)
      }
      // A retry can return a saved card but must never launch another shell.
      if (previous?.createdAt && previous.workspaceId === workspaceId && previous.sessionId === sessionId) {
        const saved = savedCard(id)
        if (saved) return toJSON(saved)
      }
      if (previous?.preparationAttempted) throw httpError(410, 'Prepared terminal is unavailable or its launch was interrupted. Use a new retryKey for a new terminal')
      const cwd = await resolvePreparedCwd(workspaceId, request.cwd)
      writeMeta(id, { name, nameSource: 'manual', sessionId, workspaceId, cwd,
        preparedCommand: command, preparedState: 'pending', preparationAttempted: true })
      const summary = await hostRequest('prepare', { id, workspaceId, cwd }, preparedRequest)
      if (!summary || summary.id !== id || summary.workspaceId !== workspaceId || summary.cwd !== cwd || summary.preparedState !== 'pending') {
        throw httpError(503, 'PTY host did not return the requested pending terminal with its supplied id and workspace')
      }
      writeMeta(id, { createdAt: summary.createdAt })
      const entry = readMeta(fromHost(summary))
      data.terminals.set(id, entry)
      return toJSON(entry)
    }
    const pending = perform().finally(() => data.preparing.delete(ticket))
    data.preparing.set(ticket, pending)
    return pending
  }

  const scoped = (id, workspace, session) => {
    if (typeof workspace !== 'string' || !workspace || typeof session !== 'string' || !session) throw httpError(400, 'workspace and session are required')
    const entry = data.terminals.has(id) ? readMeta(find(id)) : savedCard(id)
    if (!entry?.preparedState || entry.workspaceId !== workspace || entry.sessionId !== session) throw httpError(404, 'Terminal not found in this workspace and session')
    if (entry.preparedClosed) throw httpError(410, 'Prepared terminal was closed')
    if (entry.saved) data.terminals.set(id, entry)
    return entry
  }

  const get = (id, workspace, session) => {
    const entry = scoped(id, workspace, session)
    const terminal = toJSON(entry)
    if (entry.saved && entry.exited) {
      terminal.exited = data.synced
      terminal.exitCode = history.read(id)?.exitCode ?? null
    }
    return terminal
  }

  const restorePending = async (entry, request) => {
    const { id, workspaceId, cwd } = entry
    const root = await resolveRoot(workspaceId)
    const resolved = await resolvePreparedCwd(workspaceId, path.relative(root, cwd) || '.')
    if (resolved !== cwd) throw httpError(409, 'The prepared terminal directory has changed')
    if (data.stopping || !data.synced || data.terminals.get(id) !== entry || readMeta(entry).preparedClosed || entry.preparedState !== 'pending') {
      throw httpError(409, 'The prepared terminal is no longer pending')
    }
    const summary = await hostRequest('prepare', { id, workspaceId, cwd, cols: entry.cols, rows: entry.rows }, request)
    if (summary?.id !== id || summary.workspaceId !== workspaceId || summary.cwd !== cwd || summary.preparedState !== 'pending' || summary.exited) {
      throw httpError(409, 'Could not restore the pending terminal in its original workspace')
    }
    entry.saved = false
    entry.createdAt = summary.createdAt
    entry.cols = summary.cols
    entry.rows = summary.rows
  }

  const run = async (id, { workspace, session, command } = {}) => {
    if (typeof command !== 'string' || !command.trim() || command.length > 65536 || /[\x00-\x08\x0b-\x1f\x7f]/.test(command)) throw httpError(400, 'command must contain 1–65536 characters without terminal control characters')
    const entry = scoped(id, workspace, session)
    const preparedRequest = await requirePreparedHost()
    if (entry.saved && entry.preparedState === 'pending') {
      if (!entry.restoring) {
        entry.restoring = restorePending(entry, preparedRequest).finally(() => { entry.restoring = null })
      }
      await entry.restoring
    }
    if (data.stopping || !data.synced || data.terminals.get(id) !== entry) {
      throw httpError(409, 'The terminal changed while preparing to run. Reopen the card')
    }
    scoped(id, workspace, session)
    if (entry.preparedState === 'submitted') {
      if (entry.preparedError) throw httpError(409, entry.preparedError)
      if (command !== entry.preparedCommand) throw httpError(409, 'This terminal already submitted a different command')
      return toJSON(entry)
    }
    if (entry.exited) throw httpError(409, 'Terminal has exited')
    // Claim submission durably before touching the PTY. Never retry an uncertain write.
    writeMeta(id, { preparedCommand: command, preparedState: 'submitted',
      preparedError: 'Command submission has not been confirmed and will not be retried automatically' })
    entry.preparedCommand = command
    entry.preparedState = 'submitted'
    try {
      await hostRequest('runPrepared', { id, command }, preparedRequest)
      writeMeta(id, { preparedError: null })
      entry.preparedError = null
    } catch (err) {
      const preparedError = `Command submission could not be confirmed and will not be retried: ${err.message}`
      entry.preparedError = preparedError
      writeMeta(id, { preparedError })
      throw httpError(503, preparedError)
    } finally {
      broadcast(entry, submissionMessage(entry))
    }
    return toJSON(entry)
  }

  // Creates every startup terminal that is not already running. Runs are
  // serialized so overlapping calls cannot start the same terminal twice.
  const runStartup = () => {
    const run = async () => {
      if (data.stopping) return []
      const live = new Set(Array.from(data.terminals.values())
        .filter((entry) => entry.startup && !entry.exited)
        .map((entry) => entry.startup))
      const created = []
      for (const item of startup.parse(startup.read())) {
        try {
          const workspaceId = findWorkspaceId(item.workspace)
          if (!workspaceId) {
            console.warn(`terminal startup: unknown workspace "${item.workspace}"`)
            continue
          }
          const key = startupKeyOf(workspaceId, item.name)
          if (live.has(key)) continue
          live.add(key)
          created.push(await create({ workspace: workspaceId, name: item.name, startup: key, command: item.command }))
        } catch (err) {
          console.error(`terminal startup "${item.workspace}/${item.name}" failed: ${err.message}`)
        }
      }
      return created
    }
    const next = data.startupRun.catch(() => []).then(run)
    data.startupRun = next
    return next
  }

  const list = (workspace, options = {}) => {
    const all = options.all === true
    const workspaceId = workspaceKey(workspace)
    return Array.from(data.terminals.values())
      .filter((entry) => !entry.saved)
      .filter((entry) => all || entry.workspaceId === workspaceId)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(toJSON)
  }

  const rename = (id, name) => {
    if (typeof name !== 'string') throw httpError(400, 'name must be a string')
    const next = name.trim().slice(0, MAX_NAME)
    if (!next) throw httpError(400, 'name is required')
    const entry = find(id)
    writeMeta(entry.id, { name: next, nameSource: 'manual' })
    entry.name = next
    entry.nameSource = 'manual'
    return toJSON(entry)
  }

  // Categorizer callback. Never overrides a manual rename.
  const autoName = (id, name) => {
    if (typeof name !== 'string') throw httpError(400, 'result must be a string')
    const next = name.trim().slice(0, MAX_NAME)
    if (!next) throw httpError(400, 'result is empty')
    const entry = find(id)
    readMeta(entry)
    if (entry.preparedState || entry.nameSource === 'manual') return { terminal: toJSON(entry), applied: false }
    writeMeta(entry.id, { name: next, nameSource: 'auto' })
    entry.name = next
    entry.nameSource = 'auto'
    broadcast(entry, { type: 'name', name: next })
    return { terminal: toJSON(entry), applied: true }
  }

  // Names the terminal once, from the first command that says something about it.
  const watchCommands = (entry, chunk) => {
    if (entry.preparedState || entry.nameRequested) return
    const command = entry.input.feed(chunk).find(isNameable)
    if (!command) return
    entry.nameRequested = true
    if (entry.nameSource === 'manual') return
    requestTerminalName(entry.id, command)
  }

  const setGroup = (id, groupId) => {
    const next = normalizeGroupId(groupId)
    const entry = find(id)
    writeMeta(entry.id, { groupId: next })
    entry.groupId = next
    return toJSON(entry)
  }

  const kill = async (id) => {
    const entry = find(id)
    readMeta(entry)
    if (entry.preparedState) writeMeta(id, { preparedClosed: true })
    history.release(id)
    data.terminals.delete(id)
    entry.clients.forEach((socket) => socket.close(1000, 'Terminal closed'))
    entry.clients.clear()
    await hostRequest('kill', { id }).catch((err) => {
      if (err.httpStatus !== 404) throw err
    })
  }

  const handleMessage = (entry, raw) => {
    let message
    try {
      message = JSON.parse(String(raw))
    } catch {
      return
    }
    if (!message || entry.exited) return
    if (message.type === 'input' && typeof message.data === 'string') {
      if (entry.preparedState === 'pending') return
      hostClient.request('write', { id: entry.id, data: message.data }).catch(() => {})
      watchCommands(entry, message.data)
    } else if (message.type === 'resize') {
      if (entry.saved) {
        entry.cols = message.cols
        entry.rows = message.rows
        return
      }
      hostClient.request('resize', { id: entry.id, cols: message.cols, rows: message.rows })
        .then((size) => {
          entry.cols = size.cols
          entry.rows = size.rows
        })
        .catch(() => {})
    }
  }

  // The host stream is ordered: output events before the snapshot reply are in
  // the snapshot, and events after it reach the socket once it is added.
  const attach = (id, socket) => {
    if (!data.synced) {
      socket.close(CLOSE_UNAVAILABLE, 'Reconnecting to terminal host')
      return
    }
    let entry = data.terminals.get(id)
    if (!entry) {
      try {
        // A pending editor may reconnect after an API bounce without another
        // GET. Only a scoped lookup can introduce historical output.
        const saved = savedCard(id)
        if (saved?.preparedState === 'pending') entry = saved
      } catch (err) {
        console.error(`Could not load terminal card: ${err.message}`)
        socket.close(CLOSE_UNAVAILABLE, 'Could not load terminal card')
        return
      }
    }
    if (!entry || entry.preparedClosed) {
      socket.close(CLOSE_NOT_FOUND, 'Terminal not found')
      return
    }
    if (entry.saved && entry.exited) {
      replay(entry, socket)
      return
    }
    if (entry.saved) data.terminals.set(id, entry)
    const state = Object.create(null)
    state.open = true
    const detach = () => {
      state.open = false
      entry.clients.delete(socket)
    }
    socket.on('message', (raw) => handleMessage(entry, raw))
    socket.on('close', detach)
    socket.on('error', detach)
    if (entry.saved && entry.preparedState === 'pending') {
      entry.clients.add(socket)
      return
    }
    hostClient.request('snapshot', { id }, (snapshot) => {
      if (!state.open) return
      if (data.terminals.get(id) !== entry) {
        socket.close(CLOSE_NOT_FOUND, 'Terminal not found')
        return
      }
      entry.exited = snapshot.exited
      entry.exitCode = snapshot.exitCode
      if (entry.preparedState === 'submitted') send(socket, submissionMessage(entry))
      send(socket, { type: 'output', data: snapshot.data })
      if (entry.exited) send(socket, { type: 'exit', code: entry.exitCode })
      entry.clients.add(socket)
    }).catch((err) => {
      if (!state.open) return
      if (err && err.code === 'not_found') {
        if (data.terminals.get(id) === entry && entry.preparedState && !entry.preparedClosed) {
          history.release(id)
          entry.saved = true
          entry.exited = entry.preparedState === 'submitted'
          socket.close(CLOSE_GOING_AWAY, 'Reconnecting to saved terminal')
        } else {
          if (data.terminals.get(id) === entry) data.terminals.delete(id)
          socket.close(CLOSE_NOT_FOUND, 'Terminal not found')
        }
      } else {
        socket.close(CLOSE_UNAVAILABLE, 'pty host unavailable')
      }
    })
  }

  const handleHostEvent = (message) => {
    const entry = data.terminals.get(message.id)
    if (!entry) return
    if (message.type === 'output' && typeof message.data === 'string') {
      if (entry.preparedState === 'submitted') history.append(entry.id, message.data)
      broadcast(entry, { type: 'output', data: message.data })
    } else if (message.type === 'exit') {
      entry.exited = true
      entry.exitCode = message.code == null ? null : message.code
      if (entry.preparedState === 'submitted') history.finish(entry.id, entry.exitCode)
      broadcast(entry, { type: 'exit', code: entry.exitCode })
    }
  }

  // A dropped host connection is transient. Let the browser attach again
  // once we know which shells survived.
  const handleHostDisconnect = () => {
    data.synced = false
    const entries = Array.from(data.terminals.values())
    entries.forEach((entry) => {
      history.release(entry.id)
      if (entry.preparedState && !entry.preparedClosed) {
        entry.saved = true
        entry.exited = entry.preparedState === 'submitted'
      } else data.terminals.delete(entry.id)
      entry.clients.forEach((socket) => socket.close(CLOSE_GOING_AWAY, 'Terminal host reconnecting'))
      entry.clients.clear()
    })
  }

  // Rebuilds the map from the host's shells and their saved metadata.
  const sync = async () => {
    const summaries = await hostClient.request('list')
    const entries = summaries.map((summary) => readMeta(fromHost(summary)))
    // Already-named terminals are not sent to the categorizer again.
    entries.forEach((entry) => { entry.nameRequested = entry.nameSource !== null })
    data.counters.clear()
    entries.forEach((entry) => {
      const match = entry.name && DEFAULT_NAME.exec(entry.name)
      if (!match) return
      const key = entry.workspaceId || ''
      data.counters.set(key, Math.max(data.counters.get(key) || 0, Number(match[1])))
    })
    entries.forEach((entry) => {
      if (entry.name) return
      entry.name = nextName(entry.workspaceId)
      writeMeta(entry.id, { name: entry.name, groupId: entry.groupId })
    })
    const live = new Map(entries.map((entry) => [entry.id, entry]))
    data.terminals.forEach((entry, id) => {
      if (entry.saved && !live.has(id)) live.set(id, entry)
    })
    data.terminals = live
    data.synced = true
    // The detached host can produce output while the API is down.
    entries.forEach((entry) => {
      if (entry.preparedState !== 'submitted' || entry.preparedClosed) return
      hostClient.request('snapshot', { id: entry.id }, (snapshot) => {
        if (!data.stopping && !entry.saved && data.terminals.get(entry.id) === entry) history.seed(entry.id, snapshot)
      }).catch((err) => console.warn(`Could not restore terminal output: ${err.message}`))
    })
  }

  const init = async () => {
    hostClient.onEvent(handleHostEvent)
    hostClient.onDisconnect(handleHostDisconnect)
    hostClient.onConnect(() => {
      if (!data.ready || data.stopping) return
      sync()
        .then(() => runStartup())
        .catch((err) => console.error(`terminal sync failed: ${err.message}`))
    })
    await sync()
    data.ready = true
    await runStartup().catch((err) => console.error(`terminal startup failed: ${err.message}`))
  }

  // Leaves the shells running in the host; 1001 tells the UI to reconnect.
  const shutdown = () => {
    data.stopping = true
    data.terminals.forEach((entry) => {
      history.release(entry.id)
      entry.clients.forEach((socket) => socket.close(CLOSE_GOING_AWAY, 'Terminal service restarting'))
      entry.clients.clear()
    })
    hostClient.close()
  }

  return { init, create, prepare, get, run, list, rename, autoName, setGroup, kill, attach, shutdown, runStartup }
}

module.exports = createTerminalStore()
module.exports.createTerminalStore = createTerminalStore
