const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { EventEmitter } = require('node:events')
const { DatabaseSync } = require('node:sqlite')
const config = require('../config')
const paths = require('./paths')
const workspaceStore = require('./workspaceStore')
const kanbanCardIds = require('./kanbanCardIds')
const { readJsonAsync } = require('./jsonFile')
const { createRelationshipIndex } = require('./groups/relationships')

const HARNESS_MAINTENANCE_WORKER = process.env.HARNESS_MAINTENANCE_WORKER
const BUSY = ['running', 'awaiting_input']
const MAX_CACHED_QUERIES = 64
const events = new EventEmitter()

const data = Object.create(null)
data.db = null
data.statements = null
data.queryCache = null
data.ready = null
data.reconciling = null
data.lastError = null

const report = (err) => {
  const message = `session index: ${err && err.message ? err.message : err}`
  if (message === data.lastError) return
  data.lastError = message
  process.stderr.write(`${message}\n`)
}

const slimEpicJob = (epicJob) => {
  if (!epicJob || typeof epicJob !== 'object') return null
  return {
    ...(epicJob.executionId !== undefined && { executionId: epicJob.executionId }),
    ...(epicJob.ticketId !== undefined && { ticketId: epicJob.ticketId }),
    ...(epicJob.preparationSessionId !== undefined && { preparationSessionId: epicJob.preparationSessionId }),
    ...(epicJob.executionWorkspaceId !== undefined && { executionWorkspaceId: epicJob.executionWorkspaceId }),
    ...(epicJob.epicTitle !== undefined && { epicTitle: epicJob.epicTitle }),
  }
}

const prepare = (db) => ({
  addStatus: db.prepare('INSERT OR IGNORE INTO main.session_status (name) VALUES (?)'),
  addProvider: db.prepare('INSERT OR IGNORE INTO main.provider (name) VALUES (?)'),
  upsert: db.prepare(`
    INSERT INTO main.session AS s (
      id, status, provider, session_id, workspace_id, name, model, archived, pinned,
      mode, composer_started, parent_session_id, child_kind, source_session_id,
      parent_workspace_id, parent_session_name, total_tokens, duration_ms,
      epic_execution_workspace_id, epic_job,
      source_mtime_ms, data, created_at, updated_at
    ) VALUES (
      :id, :status, :provider, :sessionId, :workspaceId, :name, :model, :archived, :pinned,
      :mode, :composerStarted, :parentSessionId, :childKind, :sourceSessionId,
      :parentWorkspaceId, :parentSessionName, :totalTokens, :durationMs,
      :epicExecutionWorkspaceId, :epicJob,
      :mtimeMs, :data, :createdAt, :updatedAt
    )
    ON CONFLICT (session_id) DO UPDATE SET
      status = excluded.status,
      provider = excluded.provider,
      workspace_id = excluded.workspace_id,
      name = excluded.name,
      model = excluded.model,
      archived = excluded.archived,
      pinned = excluded.pinned,
      mode = excluded.mode,
      composer_started = excluded.composer_started,
      parent_session_id = excluded.parent_session_id,
      child_kind = excluded.child_kind,
      source_session_id = excluded.source_session_id,
      parent_workspace_id = excluded.parent_workspace_id,
      parent_session_name = excluded.parent_session_name,
      total_tokens = excluded.total_tokens,
      duration_ms = excluded.duration_ms,
      epic_execution_workspace_id = excluded.epic_execution_workspace_id,
      epic_job = excluded.epic_job,
      source_mtime_ms = excluded.source_mtime_ms,
      data = excluded.data,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at
    WHERE excluded.source_mtime_ms >= s.source_mtime_ms
  `),
  remove: db.prepare('DELETE FROM main.session WHERE session_id = ?'),
  mtimes: db.prepare('SELECT session_id, workspace_id, source_mtime_ms FROM main.session'),
  workspaceIds: db.prepare('SELECT session_id FROM main.session WHERE workspace_id = ?'),
})

// WAL and a busy timeout let the server, daemons, and CLI write concurrently.
const open = () => {
  if (data.db) return data.db
  const db = new DatabaseSync(config.dbPath)
  try {
    // This is a rebuildable mirror. API writes must not freeze requests while
    // another process holds the writer lock; reconciliation repairs a miss.
    db.exec(`PRAGMA busy_timeout = ${HARNESS_MAINTENANCE_WORKER === '1' ? 1000 : 50}`)
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA foreign_keys = ON')
    const table = db.prepare("SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = 'session'").get()
    if (!table) throw new Error(`main.session is missing in ${config.dbPath}; run \`make db.harness.deploy\``)
    data.statements = prepare(db)
    data.queryCache = new Map()
  } catch (err) {
    db.close()
    throw err
  }
  data.db = db
  return db
}

const cachedPrepare = (db, sql) => {
  const cached = data.queryCache.get(sql)
  if (cached) {
    data.queryCache.delete(sql)
    data.queryCache.set(sql, cached)
    return cached
  }
  const statement = db.prepare(sql)
  data.queryCache.set(sql, statement)
  if (data.queryCache.size > MAX_CACHED_QUERIES) {
    data.queryCache.delete(data.queryCache.keys().next().value)
  }
  return statement
}

const ownerByCwd = (session, workspaces) => {
  const cwd = session.cwd || config.workBase
  const owner = workspaces.find((workspace) => workspace.cwd === cwd)
  return owner ? owner.id : null
}

// Only advance cached pages if visibility and timestamp are the sole sidebar
// changes. In particular, a parent rename or move can affect other rows.
const archiveVersion = row => {
  const previous = cachedPrepare(data.db, `
    SELECT workspace_id AS workspaceId, name, provider, model, status, pinned, mode,
      created_at AS createdAt, composer_started AS composerStarted,
      parent_session_id AS parentSessionId, child_kind AS childKind, source_session_id AS sourceSessionId,
      parent_workspace_id AS parentWorkspaceId, parent_session_name AS parentSessionName,
      total_tokens AS totalTokens, duration_ms AS durationMs, epic_job AS epicJob,
      epic_execution_workspace_id AS epicExecutionWorkspaceId
    FROM main.session WHERE session_id = ?
  `).get(row.sessionId)
  if (previous && Object.keys(previous).every(key => previous[key] === row[key])) return version()
}

const writeRow = (session, mtimeMs, workspaceId, trackArchive = false) => {
  const statements = data.statements
  const slimJob = slimEpicJob(session.epicJob)
  const totalTokens = Number.isFinite(session.totals?.tokens?.total) ? Math.trunc(session.totals.tokens.total) : 0
  const durationMs = Number.isFinite(session.totals?.durationMs) ? Math.trunc(session.totals.durationMs) : 0
  const row = {
    id: crypto.randomUUID(),
    status: session.status || null,
    provider: session.provider || null,
    sessionId: session.id,
    workspaceId: workspaceId || null,
    name: session.name ?? null,
    model: session.model ?? null,
    archived: session.archived ? 1 : 0,
    pinned: session.pinned ? 1 : 0,
    mode: session.mode ?? null,
    composerStarted: typeof session.composerStarted === 'boolean' ? (session.composerStarted ? 1 : 0) : null,
    parentSessionId: session.parentSessionId ?? null,
    childKind: session.childKind ?? null,
    sourceSessionId: session.sourceSessionId ?? null,
    parentWorkspaceId: session.parentWorkspaceId ?? null,
    parentSessionName: session.parentSessionName ?? null,
    totalTokens,
    durationMs,
    epicExecutionWorkspaceId: session.epicJob?.executionWorkspaceId ?? null,
    epicJob: slimJob ? JSON.stringify(slimJob) : null,
    mtimeMs,
    data: JSON.stringify(session),
    createdAt: session.createdAt ?? 0,
    updatedAt: session.updatedAt ?? null,
  }
  const before = trackArchive && row.archived && events.listenerCount('archive') && archiveVersion(row)
  // Unknown statuses and providers are registered so their rows still satisfy the lookups.
  if (session.status) statements.addStatus.run(session.status)
  if (session.provider) statements.addProvider.run(session.provider)
  const { changes } = statements.upsert.run(row)
  if (before && changes) return { before, after: version(), id: row.sessionId, updatedAt: row.updatedAt }
}

// Never throws: a failed index write must not break the caller's file write.
const upsert = (session, mtimeMs, writeDir = config.writeDir) => {
  try {
    const db = open()
    const workspaceId = paths.locateSession(session.id, writeDir)?.workspaceId ||
      session.workspaceId ||
      ownerByCwd(session, workspaceStore.listWorkspaces(writeDir))
    // Capture both versions under the writer lock, then publish only after commit.
    let archive
    db.exec('BEGIN IMMEDIATE')
    try {
      archive = writeRow(session, mtimeMs, workspaceId, true)
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
    if (archive) events.emit('archive', archive)
  } catch (err) {
    report(err)
  }
}

// Keep provider options and card links out of sidebar rows.
const LIST_OMIT = ['codex', 'grok', 'claude', 'kanbanCardIds']

const listRow = (session) => {
  const row = { ...session }
  for (const key of LIST_OMIT) delete row[key]
  return row
}

// data_version tracks other connections. total_changes also covers writes
// made by the API itself, including reconciliation on this connection.
const version = () => {
  const db = open()
  data.statements.version ??= db.prepare('PRAGMA data_version')
  data.statements.changes ??= db.prepare('SELECT total_changes() AS changes')
  return [data.statements.version.get().data_version, data.statements.changes.get().changes].join(':')
}

const sidebarColumns = `
  s.session_id, s.workspace_id, s.name, s.provider, s.model, s.status,
  CASE WHEN s.status = 'queued' AND s.name IS NULL
    THEN SUBSTR(JSON_EXTRACT(s.data, '$.runAfter.prompt'), 1, 80) END AS queued_preview,
  s.pinned, s.archived, s.mode, s.created_at, s.updated_at,
  s.composer_started, s.parent_session_id, s.child_kind, s.source_session_id,
  s.parent_workspace_id, s.parent_session_name, s.total_tokens, s.duration_ms, s.epic_job,
  p.session_id AS joined_parent_id, p.workspace_id AS joined_parent_workspace_id, p.name AS joined_parent_name
`

const jobsColumns = `
  s.session_id, s.workspace_id, s.name, s.provider, s.model, s.status,
  s.pinned, s.archived, s.created_at, s.updated_at
`

const sidebarRowFromColumns = (row) => {
  const workspaceId = row.workspace_id
  const hasParent = Boolean(row.joined_parent_id)
  const parentWorkspaceId = hasParent ? row.joined_parent_workspace_id : row.parent_workspace_id
  return {
    sidebarOnly: true,
    id: row.session_id,
    workspaceId,
    name: row.name,
    ...(row.queued_preview && { queuedPreview: row.queued_preview }),
    provider: row.provider,
    model: row.model,
    status: row.status,
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    mode: row.mode,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.composer_started !== null && { composerStarted: Boolean(row.composer_started) }),
    parentSessionId: row.parent_session_id || undefined,
    childKind: row.child_kind || undefined,
    sourceSessionId: row.source_session_id || undefined,
    ...(parentWorkspaceId && parentWorkspaceId !== workspaceId && { parentWorkspaceId }),
    parentSessionName: hasParent ? row.joined_parent_name : (row.parent_session_name || undefined),
    totals: { tokens: { total: row.total_tokens || 0 }, durationMs: row.duration_ms || 0 },
    ...(row.epic_job && { epicJob: JSON.parse(row.epic_job) }),
  }
}

const jobRowFromColumns = (row) => ({
  id: row.session_id,
  workspaceId: row.workspace_id,
  name: row.name,
  provider: row.provider,
  model: row.model,
  status: row.status,
  pinned: Boolean(row.pinned),
  archived: Boolean(row.archived),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

// Project a sidebar branch across workspace boundaries without moving records
// or widening the default workspace list. UNION also handles returning branches.
const attachedTree = `
  WITH RECURSIVE tree(id) AS (
    SELECT session_id FROM main.session WHERE workspace_id = :workspaceId
    UNION
    SELECT session_id FROM main.session
    WHERE epic_execution_workspace_id IS NOT NULL AND epic_execution_workspace_id = :workspaceId
    UNION
    SELECT s.session_id FROM main.session s
    JOIN tree ON s.parent_session_id = tree.id
    WHERE s.parent_session_id IS NOT NULL AND COALESCE(s.child_kind, '') != 'fork'
  )
`

const query = ({ workspaceId, includeArchived = false, includeAttached = false, active, statuses, provider, updatedSince, orderBy = 'createdAt', order = 'desc', limit, fields } = {}) => {
  const db = open()
  const where = []
  const params = {}
  const attached = workspaceId && includeAttached
  if (workspaceId) {
    where.push(attached ? 's.session_id IN (SELECT id FROM tree)' : 's.workspace_id = :workspaceId')
    params.workspaceId = workspaceId
  }
  if (!includeArchived) where.push('s.archived = 0')
  if (statuses) {
    if (!statuses.length) return []
    where.push(`s.status IN (${statuses.map((status, index) => {
      params[`status${index}`] = status
      return `:status${index}`
    }).join(', ')})`)
  }
  if (provider) {
    where.push('s.provider = :provider')
    params.provider = provider
  }
  if (updatedSince !== undefined) {
    where.push('s.updated_at >= :updatedSince')
    params.updatedSince = updatedSince
  }
  const busy = BUSY.map((status) => `'${status}'`).join(', ')
  if (active === true) where.push(`s.status IN (${busy})`)
  if (active === false) where.push(`COALESCE(s.status, '') NOT IN (${busy})`)
  const column = orderBy === 'updatedAt' ? 'COALESCE(s.updated_at, s.created_at)' : 's.created_at'
  const direction = order === 'asc' ? 'ASC' : 'DESC'
  const isSidebar = fields === 'sidebar'
  const isJobs = fields === 'jobs'
  if (isJobs) {
    where.push('s.workspace_id IS NOT :systemWorkspaceId')
    params.systemWorkspaceId = workspaceStore.SYSTEM_WORKSPACE_ID
  }
  const columns = isSidebar
    ? sidebarColumns
    : isJobs
      ? jobsColumns
      : attached
        ? 's.data, CASE WHEN s.parent_workspace_id IS NOT NULL THEN p.name END AS parent_name'
        : 's.data'
  const joinParent = isSidebar || (!isJobs && attached)
  const joinSql = joinParent
    ? " LEFT JOIN main.session p ON p.session_id = s.parent_session_id AND COALESCE(s.child_kind, '') != 'fork'"
    : ''
  let sql = `${attached ? attachedTree : ''}SELECT ${columns} FROM main.session s${joinSql}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`
  const jobOrder = isJobs
    ? `CASE WHEN s.status IN (${busy}, 'subagent') THEN 0 ELSE 1 END, `
    : ''
  sql += ` ORDER BY ${jobOrder}${column} ${direction}, s.session_id ${direction}`
  if (limit !== undefined) {
    sql += ' LIMIT :limit'
    params.limit = limit
  }
  const rows = cachedPrepare(db, sql).all(params)
  if (isSidebar) return rows.map(sidebarRowFromColumns)
  if (isJobs) return rows.map(jobRowFromColumns)
  const sessions = rows.map(row => {
    const session = JSON.parse(row.data)
    if (row.parent_name) session.parentSessionName = row.parent_name
    return session
  })
  return fields === 'list' ? sessions.map(listRow) : sessions
}

// Include archived sessions outside the current page without widening scope.
const contains = (workspaceId, id) => {
  open()
  data.statements.contains ??= data.db.prepare('SELECT 1 FROM main.session WHERE workspace_id = ? AND session_id = ?')
  return Boolean(data.statements.contains.get(workspaceId, id))
}

const workspaceSessionIds = (workspaceId) => {
  open()
  return new Set(data.statements.workspaceIds.all(workspaceId).map(row => row.session_id))
}

const membershipCandidates = () => open().prepare(`
  SELECT session_id AS id, workspace_id AS workspaceId FROM main.session
  WHERE json_type(data, '$.councilRunId') IS NOT NULL OR json_type(data, '$.visionModeRunId') IS NOT NULL
    OR json_type(data, '$.visionModeRole') IS NOT NULL OR json_type(data, '$.sidebarOrigin') IS NOT NULL
`).all()

const kanbanSessions = historical => {
  open()
  data.statements.kanbanSessions ??= data.db.prepare(`
    SELECT session_id AS id, workspace_id AS workspaceId, name, status, created_at AS createdAt, archived,
      mode,
      json_extract(data, '$.kanbanCardIds') AS cardIds,
      json_extract(data, '$.kanbanTask.itemId') AS taskId,
      json_extract(epic_job, '$.ticketId') AS ticketId
    FROM main.session
    WHERE workspace_id IS NOT NULL AND (
      cardIds IS NOT NULL OR taskId IS NOT NULL OR ticketId IS NOT NULL
      OR session_id IN (SELECT value FROM json_each(?))
    )
    ORDER BY created_at DESC, session_id DESC
  `)
  const rows = data.statements.kanbanSessions.all(JSON.stringify([...historical.keys()]))
  return rows.flatMap(({ cardIds, taskId, ticketId, archived, ...session }) => {
    const ids = kanbanCardIds(JSON.parse(cardIds || '[]'), taskId, ticketId, historical.get(session.id))
    return ids.map(cardId => ({ ...session, cardId, archived: Boolean(archived) }))
  })
}

const workflowChildIds = (parentSessionId) => {
  if (!parentSessionId) return []
  open()
  data.statements.workflowChildIds ??= data.db.prepare(`
    SELECT session_id FROM main.session
    WHERE parent_session_id IS NOT NULL AND parent_session_id = ? AND child_kind = 'workflow'
  `)
  return data.statements.workflowChildIds.all(parentSessionId).map((row) => row.session_id)
}

// UNION (not UNION ALL) stops on parent cycles.
const descendants = (sessionId) => {
  open()
  data.statements.descendants ??= data.db.prepare(`
    WITH RECURSIVE tree(id) AS (
      SELECT ?
      UNION
      SELECT s.session_id FROM main.session s
      JOIN tree ON s.parent_session_id = tree.id
      WHERE s.parent_session_id IS NOT NULL AND COALESCE(s.child_kind, '') != 'fork'
    )
    SELECT session_id AS id, archived FROM main.session
    WHERE session_id IN (SELECT id FROM tree) AND session_id != ?
  `)
  return data.statements.descendants.all(sessionId, sessionId)
    .map((row) => ({ id: row.id, archived: Boolean(row.archived) }))
}

const statMtime = async (file) => {
  try {
    return (await fs.promises.stat(file)).mtimeMs
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

const listDirNames = async (dir) => {
  try {
    return (await fs.promises.readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
}

const listSources = async (writeDir, workspaces) => {
  const sources = []
  const seen = new Set()
  for (const workspace of workspaces) {
    const dir = paths.sessionsDir(workspace.id, writeDir)
    for (const name of await listDirNames(dir)) {
      if (seen.has(name)) continue
      seen.add(name)
      paths.rememberSession(name, workspace.id, writeDir)
      sources.push({ id: name, workspaceId: workspace.id, file: path.join(dir, name, 'session.json') })
    }
  }
  const legacyDir = paths.legacySessionsDir(writeDir)
  for (const name of await listDirNames(legacyDir)) {
    if (seen.has(name)) continue
    seen.add(name)
    paths.rememberLegacySession(name, writeDir)
    sources.push({ id: name, workspaceId: null, file: path.join(legacyDir, name, 'session.json') })
  }
  return sources
}

const readChanged = async (source) => {
  try {
    const session = await readJsonAsync(source.file, null)
    if (!session) return null
    if (await statMtime(source.file) !== source.mtimeMs) return null
    return { source, session: { ...session, id: session.id || source.id } }
  } catch (err) {
    report(new Error(`skipped ${source.file}: ${err.message}`))
    return null
  }
}

const inBatches = async (items, visit, size = 32) => {
  const results = []
  let at = 0
  while (at < items.length) {
    results.push(...await Promise.all(items.slice(at, at + size).map(visit)))
    at += size
  }
  return results
}

// Rows are read before the directory walk so sessions created mid-walk are never deleted.
const reconcileOnce = async (writeDir, force) => {
  const db = open()
  const rows = new Map(data.statements.mtimes.all().map(row => [row.session_id, row]))
  const workspaces = await workspaceStore.listWorkspacesAsync(writeDir)
  const sources = await listSources(writeDir, workspaces)
  const present = (await inBatches(sources, async (source) => ({ ...source, mtimeMs: await statMtime(source.file) })))
    .filter((source) => source.mtimeMs !== null)
  const changed = (await inBatches(present
    .filter(source => force || rows.get(source.id)?.source_mtime_ms !== source.mtimeMs ||
      (source.workspaceId && rows.get(source.id)?.workspace_id !== source.workspaceId)), readChanged))
    .filter(Boolean)
  const keep = new Set(present.map((source) => source.id))
  const removed = [...rows.keys()].filter(id => !keep.has(id))
  const changes = [
    ...changed.map(({ source, session }) => () => writeRow(session, source.mtimeMs,
      source.workspaceId || session.workspaceId || ownerByCwd(session, workspaces))),
    ...removed.map(id => () => data.statements.remove.run(id)),
  ]
  // Short transactions allow API writes between batches; an unchanged sweep
  // never takes the SQLite writer lock.
  let at = 0
  while (at < changes.length) {
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const change of changes.slice(at, at + 64)) change()
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
    at += 64
    await new Promise(resolve => setImmediate(resolve))
  }
  // Reuse this sweep's deltas for moved, removed or externally restored
  // sessions. Normal session writes have already advanced their mtimes.
  const repairs = new Map()
  const repair = (workspaceId, id) => {
    if (!workspaceId) return
    if (!repairs.has(workspaceId)) repairs.set(workspaceId, new Set())
    repairs.get(workspaceId).add(id)
  }
  if (!force) {
    for (const id of removed) repair(rows.get(id).workspace_id, id)
    for (const { source } of changed) {
      repair(rows.get(source.id)?.workspace_id, source.id)
      repair(source.workspaceId, source.id)
    }
  }
  const relationships = []
  for (const workspace of workspaces) {
    try {
      const index = createRelationshipIndex(workspace.id, writeDir)
      relationships.push(index.reconcile(force, repairs.get(workspace.id)))
    } catch (error) {
      relationships.push({ workspaceId: workspace.id, partial: true, error: error.code || 'invalid_workspace' })
    }
    await new Promise(resolve => setImmediate(resolve))
  }
  return { indexed: changed.length, removed: removed.length, total: present.length, relationships }
}

const reconcile = (writeDir = config.writeDir, { force = false } = {}) => {
  if (data.reconciling) return force
    ? data.reconciling.then(() => reconcile(writeDir, { force }))
    : data.reconciling
  const run = reconcileOnce(writeDir, force).finally(() => { data.reconciling = null })
  data.reconciling = run
  data.ready ??= run.catch(() => {})
  return run
}

const whenReady = () => data.ready || Promise.resolve()

// Existing installations can serve their saved index immediately. A genuinely
// empty index must finish its first seed before the UI decides a chat is gone.
const waitForInitialSeed = (ready) => {
  if (open().prepare('SELECT 1 FROM main.session LIMIT 1').get()) return
  data.ready = ready
}

module.exports = {
  upsert,
  onArchive: listener => events.on('archive', listener),
  version,
  query,
  contains,
  workspaceSessionIds,
  membershipCandidates,
  kanbanSessions,
  workflowChildIds,
  descendants,
  reconcile,
  whenReady,
  waitForInitialSeed,
}
