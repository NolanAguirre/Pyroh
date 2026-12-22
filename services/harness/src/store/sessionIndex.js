const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { DatabaseSync } = require('node:sqlite')
const config = require('../config')
const paths = require('./paths')
const workspaceStore = require('./workspaceStore')
const kanbanCardIds = require('./kanbanCardIds')
const { readJsonAsync } = require('./jsonFile')
const { createRelationshipIndex } = require('./groups/relationships')

const BUSY = ['running', 'awaiting_input']

const data = Object.create(null)
data.db = null
data.statements = null
data.ready = null
data.reconciling = null
data.lastError = null

const report = (err) => {
  const message = `session index: ${err && err.message ? err.message : err}`
  if (message === data.lastError) return
  data.lastError = message
  process.stderr.write(`${message}\n`)
}

const prepare = (db) => ({
  addStatus: db.prepare('INSERT OR IGNORE INTO main.session_status (name) VALUES (?)'),
  addProvider: db.prepare('INSERT OR IGNORE INTO main.provider (name) VALUES (?)'),
  upsert: db.prepare(`
    INSERT INTO main.session AS s (
      id, status, provider, session_id, workspace_id, name, model, archived, pinned,
      source_mtime_ms, data, created_at, updated_at
    ) VALUES (
      :id, :status, :provider, :sessionId, :workspaceId, :name, :model, :archived, :pinned,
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
      source_mtime_ms = excluded.source_mtime_ms,
      data = excluded.data,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at
    WHERE excluded.source_mtime_ms >= s.source_mtime_ms
  `),
  remove: db.prepare('DELETE FROM main.session WHERE session_id = ?'),
  mtimes: db.prepare('SELECT session_id, workspace_id, source_mtime_ms FROM main.session'),
})

// WAL and a busy timeout let the server, daemons, and CLI write concurrently.
const open = () => {
  if (data.db) return data.db
  const db = new DatabaseSync(config.dbPath)
  try {
    // This is a rebuildable mirror. API writes must not freeze requests while
    // another process holds the writer lock; reconciliation repairs a miss.
    db.exec(`PRAGMA busy_timeout = ${process.env.HARNESS_MAINTENANCE_WORKER === '1' ? 1000 : 50}`)
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA foreign_keys = ON')
    const table = db.prepare("SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = 'session'").get()
    if (!table) throw new Error(`main.session is missing in ${config.dbPath}; run \`make db.harness.deploy\``)
    data.statements = prepare(db)
  } catch (err) {
    db.close()
    throw err
  }
  data.db = db
  return db
}

const ownerByCwd = (session, workspaces) => {
  const cwd = session.cwd || config.workBase
  const owner = workspaces.find((workspace) => workspace.cwd === cwd)
  return owner ? owner.id : null
}

// Unknown statuses and providers are registered so their rows still satisfy the lookups.
const writeRow = (session, mtimeMs, workspaceId) => {
  const statements = data.statements
  if (session.status) statements.addStatus.run(session.status)
  if (session.provider) statements.addProvider.run(session.provider)
  statements.upsert.run({
    id: crypto.randomUUID(),
    status: session.status || null,
    provider: session.provider || null,
    sessionId: session.id,
    workspaceId: workspaceId || null,
    name: session.name ?? null,
    model: session.model ?? null,
    archived: session.archived ? 1 : 0,
    pinned: session.pinned ? 1 : 0,
    mtimeMs,
    data: JSON.stringify(session),
    createdAt: session.createdAt ?? 0,
    updatedAt: session.updatedAt ?? null,
  })
}

// Never throws: a failed index write must not break the caller's file write.
const upsert = (session, mtimeMs, writeDir = config.writeDir) => {
  try {
    const db = open()
    const workspaceId = paths.locateSession(session.id, writeDir)?.workspaceId ||
      session.workspaceId ||
      ownerByCwd(session, workspaceStore.listWorkspaces(writeDir))
    db.exec('BEGIN IMMEDIATE')
    try {
      writeRow(session, mtimeMs, workspaceId)
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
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
  s.data, s.workspace_id,
  CASE WHEN json_extract(s.data, '$.parentSessionId') IS NOT NULL
    AND COALESCE(json_extract(s.data, '$.childKind'), '') != 'fork'
    THEN (SELECT json_object('workspaceId', p.workspace_id, 'name', p.name)
          FROM main.session p WHERE p.session_id = json_extract(s.data, '$.parentSessionId'))
  END AS parent
`

const sidebarRow = (session, row) => {
  const { id, name, provider, model, status, pinned, archived, mode, createdAt, updatedAt,
    composerStarted, totals, parentSessionId, childKind, sourceSessionId, epicJob } = session
  const workspaceId = row.workspace_id ?? session.workspaceId
  const parent = row.parent && JSON.parse(row.parent)
  const parentWorkspaceId = parent?.workspaceId ?? session.parentWorkspaceId
  return {
    sidebarOnly: true, id, workspaceId, name, provider, model, status, pinned, archived, mode,
    createdAt, updatedAt, composerStarted, parentSessionId, childKind, sourceSessionId,
    ...(parentWorkspaceId && parentWorkspaceId !== workspaceId && { parentWorkspaceId }),
    parentSessionName: parent ? parent.name : session.parentSessionName,
    totals: { tokens: { total: totals?.tokens?.total ?? 0 }, durationMs: totals?.durationMs ?? 0 },
    ...(epicJob && { epicJob: {
      executionId: epicJob.executionId,
      ticketId: epicJob.ticketId,
      preparationSessionId: epicJob.preparationSessionId,
      executionWorkspaceId: epicJob.executionWorkspaceId,
      epicTitle: epicJob.epicTitle,
    } }),
  }
}

// Project a sidebar branch across workspace boundaries without moving records
// or widening the default workspace list. UNION also handles returning branches.
const attachedTree = `
  WITH RECURSIVE links(id, parent) AS MATERIALIZED (
    SELECT session_id, json_extract(data, '$.parentSessionId') FROM main.session
    WHERE json_extract(data, '$.parentSessionId') IS NOT NULL
      AND COALESCE(json_extract(data, '$.childKind'), '') != 'fork'
  ), tree(id) AS (
    SELECT session_id FROM main.session
    WHERE workspace_id = :workspaceId OR json_extract(data, '$.epicJob.executionWorkspaceId') = :workspaceId
    UNION
    SELECT links.id FROM links JOIN tree ON links.parent = tree.id
  )
`

const query = ({ workspaceId, includeArchived = false, includeAttached = false, active, statuses, provider, updatedSince, orderBy = 'createdAt', order = 'desc', limit, fields } = {}) => {
  const db = open()
  const where = []
  const params = {}
  const attached = workspaceId && includeAttached
  if (workspaceId) {
    where.push(attached ? 'session_id IN (SELECT id FROM tree)' : 'workspace_id = :workspaceId')
    params.workspaceId = workspaceId
  }
  if (!includeArchived) where.push('archived = 0')
  if (statuses) {
    if (!statuses.length) return []
    where.push(`status IN (${statuses.map((status, index) => {
      params[`status${index}`] = status
      return `:status${index}`
    }).join(', ')})`)
  }
  if (provider) {
    where.push('provider = :provider')
    params.provider = provider
  }
  if (updatedSince !== undefined) {
    where.push('updated_at >= :updatedSince')
    params.updatedSince = updatedSince
  }
  const busy = BUSY.map((status) => `'${status}'`).join(', ')
  if (active === true) where.push(`status IN (${busy})`)
  if (active === false) where.push(`COALESCE(status, '') NOT IN (${busy})`)
  const column = orderBy === 'updatedAt' ? 'COALESCE(updated_at, created_at)' : 'created_at'
  const direction = order === 'asc' ? 'ASC' : 'DESC'
  const columns = fields === 'sidebar' ? sidebarColumns : attached ? `s.data, CASE WHEN json_extract(s.data, '$.parentWorkspaceId') IS NOT NULL THEN
    (SELECT p.name FROM main.session p WHERE p.session_id = json_extract(s.data, '$.parentSessionId'))
    END AS parent_name` : 's.data'
  let sql = `${attached ? attachedTree : ''}SELECT ${columns} FROM main.session s${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`
  sql += ` ORDER BY ${column} ${direction}, session_id ${direction}`
  if (limit !== undefined) {
    sql += ' LIMIT :limit'
    params.limit = limit
  }
  const sessions = db.prepare(sql).all(params).map(row => {
    const session = JSON.parse(row.data)
    if (fields === 'sidebar') return sidebarRow(session, row)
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

const membershipCandidates = () => open().prepare(`
  SELECT session_id AS id, workspace_id AS workspaceId FROM main.session
  WHERE json_type(data, '$.councilRunId') IS NOT NULL OR json_type(data, '$.visionModeRunId') IS NOT NULL
    OR json_type(data, '$.visionModeRole') IS NOT NULL OR json_type(data, '$.sidebarOrigin') IS NOT NULL
`).all()

const kanbanSessions = historical => {
  open()
  data.statements.kanbanSessions ??= data.db.prepare(`
    SELECT session_id AS id, workspace_id AS workspaceId, name, status, created_at AS createdAt, archived,
      json_extract(data, '$.mode') AS mode,
      json_extract(data, '$.kanbanCardIds') AS cardIds,
      json_extract(data, '$.kanbanTask.itemId') AS taskId,
      json_extract(data, '$.epicJob.ticketId') AS ticketId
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

// UNION (not UNION ALL) stops on parent cycles.
const descendants = (sessionId) => {
  open()
  data.statements.descendants ??= data.db.prepare(`
    WITH RECURSIVE tree(id) AS (
      SELECT ?
      UNION
      SELECT s.session_id FROM main.session s
      JOIN tree ON json_extract(s.data, '$.parentSessionId') = tree.id
      WHERE COALESCE(json_extract(s.data, '$.childKind'), '') != 'fork'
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
  for (let at = 0; at < items.length; at += size) {
    results.push(...await Promise.all(items.slice(at, at + size).map(visit)))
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
  for (let at = 0; at < changes.length; at += 64) {
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const change of changes.slice(at, at + 64)) change()
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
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
  version,
  query,
  contains,
  membershipCandidates,
  kanbanSessions,
  descendants,
  reconcile,
  whenReady,
  waitForInitialSeed,
}
