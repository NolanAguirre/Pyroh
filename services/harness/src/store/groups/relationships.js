const path = require('node:path')
const config = require('../../config')
const paths = require('../paths')
const { writeJson } = require('../jsonFile')
const { invalid } = require('./layout')
const { identity } = require('./relationshipSources')
const { createCache } = require('./relationshipCache')

const MAX_DEPTH = 32
const MAX_EDGES = 2000
const SNAPSHOT_MEMORY_LIMIT = 10000
const emptyRows = []
const stamps = new Map()

const bumpStamp = workspaceId => {
  if (!workspaceId) return
  stamps.set(workspaceId, (stamps.get(workspaceId) || 0) + 1)
}

const writeStamp = workspaceId => stamps.get(workspaceId) || 0

const bound = (value, maximum) => {
  if (value == null) return maximum
  if (!Number.isSafeInteger(value) || value < 1) throw invalid('Invalid traversal limit')
  return Math.min(value, maximum)
}

const cmpText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

const compareForward = (a, b) => cmpText(a.parent_run, b.parent_run)
  || cmpText(a.child_type, b.child_type)
  || cmpText(a.child_id, b.child_id)
  || cmpText(a.child_run, b.child_run)
  || cmpText(a.key, b.key)

const compareReverse = (a, b) => cmpText(a.child_run, b.child_run)
  || cmpText(a.parent_type, b.parent_type)
  || cmpText(a.parent_id, b.parent_id)
  || cmpText(a.parent_run, b.parent_run)
  || cmpText(a.key, b.key)

// Build an in-memory adjacency lookup for one navigation snapshot so listing
// hundreds of sessions does not issue hundreds of correlated SQLite queries.
const snapshotNavigation = db => {
  const count = db.prepare('SELECT COUNT(*) AS count FROM edge').get().count
  if (count === 0) return () => () => emptyRows
  if (count > SNAPSHOT_MEMORY_LIMIT) return reverse => adjacent(db, reverse, true)

  const rows = db.prepare('SELECT key, parent_type, parent_id, parent_run, child_type, child_id, child_run, entry FROM edge').all()
  const turnPairs = new Set()
  for (const row of rows) {
    if (row.parent_type === 'session' && row.child_type === 'session' && row.child_run !== '') {
      turnPairs.add(`${row.parent_id}\0${row.parent_run}\0${row.child_id}`)
    }
  }
  const byChildAll = new Map()
  const byChildExact = new Map()
  const byParentAll = new Map()
  const byParentExact = new Map()
  const push = (map, key, row) => {
    const bucket = map.get(key)
    if (bucket) bucket.rows.push(row)
    else map.set(key, { sorted: false, rows: [row] })
  }
  for (const row of rows) {
    const suppressed = row.parent_type === 'session' && row.child_run === ''
      && turnPairs.has(`${row.parent_id}\0${row.parent_run}\0${row.child_id}`)
    push(byChildExact, `${row.child_type}\0${row.child_id}\0${row.child_run}`, row)
    if (!suppressed) {
      push(byChildAll, `${row.child_type}\0${row.child_id}`, row)
      push(byParentAll, `${row.parent_type}\0${row.parent_id}`, row)
      push(byParentExact, `${row.parent_type}\0${row.parent_id}\0${row.parent_run}`, row)
    }
  }
  const readBucket = (map, key, compare, limit) => {
    const bucket = map.get(key)
    if (!bucket) return emptyRows
    if (!bucket.sorted) {
      if (bucket.rows.length > 1) bucket.rows.sort(compare)
      bucket.sorted = true
    }
    return bucket.rows.length > limit ? bucket.rows.slice(0, limit) : bucket.rows
  }
  return reverse => {
    const allMap = reverse ? byChildAll : byParentAll
    const exactMap = reverse ? byChildExact : byParentExact
    const compare = reverse ? compareReverse : compareForward
    return (node, root, limit) => (root && node.type === 'session' && !node.runId
      ? readBucket(allMap, `${node.type}\0${node.id}`, compare, limit)
      : readBucket(exactMap, `${node.type}\0${node.id}\0${node.runId || ''}`, compare, limit))
  }
}

// Only a root session without runId selects all its turns. A session-only
// hop in a path must never turn into permission to follow every other run.
const adjacent = (db, reverse, navigation = false) => {
  const from = reverse ? 'child' : 'parent'
  const to = reverse ? 'parent' : 'child'
  const prepare = exact => db.prepare(`
    SELECT * FROM edge AS e
    WHERE ${from}_type = ? AND ${from}_id = ? ${exact ? `AND ${from}_run = ?` : ''}
      ${navigation ? '' : "AND key NOT LIKE 'legacy:%' AND key NOT LIKE 'review:%'"}
      AND NOT (${reverse && exact ? '0' : '1'} AND e.parent_type = 'session' AND e.child_run = '' AND EXISTS (
        SELECT 1 FROM edge AS t WHERE t.parent_type = 'session' AND t.parent_id = e.parent_id
          AND t.parent_run = e.parent_run AND t.child_type = 'session' AND t.child_id = e.child_id AND t.child_run != ''
      ))
    ORDER BY ${from}_run, ${to}_type, ${to}_id, ${to}_run, key LIMIT ?
  `)
  const all = prepare(false)
  const exact = prepare(true)
  return (node, root, limit) => root && node.type === 'session' && !node.runId
    ? all.all(node.type, node.id, limit)
    : exact.all(node.type, node.id, node.runId || '', limit)
}

const parseEntry = row => {
  if (!row.parsedEntry) row.parsedEntry = JSON.parse(row.entry)
  return row.parsedEntry
}

const traverse = (workspaceId, db, sources, status, root, reverse, recursive, depth, limit, neighbors = adjacent(db, reverse)) => {
  const result = { workspaceId, paths: [], warnings: [], partial: false }
  const warn = (code, target) => {
    result.partial = true
    result.warnings.push({ code, ...(target && { target }) })
  }
  if (status.failures) warn('incomplete_index')
  if (status.active) warn('pending_update')
  const available = new Map()
  const exists = node => {
    const key = JSON.stringify(node)
    if (!available.has(key)) {
      try {
        available.set(key, sources.exists(node))
        if (!available.get(key)) warn('missing_target', node)
      } catch {
        available.set(key, false)
        warn('invalid_target', node)
      }
    }
    return available.get(key)
  }
  if (!exists(root)) return result
  const queue = [{ node: root, trail: [], seen: new Set([JSON.stringify(root)]) }]
  let remaining = limit
  for (const { node, trail, seen } of queue) {
    const capped = trail.length >= depth
    const rows = neighbors(node, !trail.length, capped ? 1 : remaining + 1)
    if (capped && rows.length) {
      warn('depth_limit', node)
      continue
    }
    for (const row of rows) {
      if (remaining === 0) {
        warn('edge_limit')
        return result
      }
      remaining--
      const parent = identity(workspaceId, { type: row.parent_type, id: row.parent_id, runId: row.parent_run || null })
      const child = identity(workspaceId, { type: row.child_type, id: row.child_id, runId: row.child_run || null })
      const next = reverse ? parent : child
      const key = JSON.stringify(next)
      if (seen.has(key)) {
        warn('cycle', next)
        continue
      }
      const edge = { parent, child, entry: parseEntry(row) }
      if (sources.visible && !sources.visible(edge)) continue
      const path = [...trail, edge]
      result.paths.push(path)
      const present = exists(next)
      if (node.type === 'session' && !node.runId) exists(reverse ? child : parent)
      if (present && recursive) queue.push({ node: next, trail: path, seen: new Set(seen).add(key) })
    }
  }
  return result
}

const unavailable = workspaceId => ({ workspaceId, paths: [], partial: true, warnings: [{ code: 'index_unavailable' }] })

const createRelationshipIndex = (workspaceId, writeDir = config.writeDir) => {
  const cache = createCache(workspaceId, writeDir)
  const query = (reverse, recursive) => (target, { maxDepth, maxEdges } = {}) => {
    const root = identity(workspaceId, target)
    const depth = bound(maxDepth, MAX_DEPTH)
    const limit = bound(maxEdges, MAX_EDGES)
    try {
      return cache.read((db, sources, status) =>
        traverse(workspaceId, db, sources, status, root, reverse, recursive, depth, limit))
    } catch (error) {
      if (error.status === 400) throw error
      return unavailable(workspaceId)
    }
  }
  // The sidebar resolves one workspace page against a single snapshot.
  // Visibility is checked at session level, so missing historic turn files
  // cannot hide an otherwise readable session or require transcript reads.
  const navigation = (contains, visit, { snapshotOnly = false } = {}) => {
    if (snapshotOnly) return cache.snapshot((db, status) => navigate(db, status, contains, visit))
    return cache.read((db, _, status) => navigate(db, status, contains, visit))
  }
  const navigate = (db, status, contains, visit) => {
    const groups = require('./index').createGroupStore(workspaceId, writeDir)
    const legacy = require('./legacyNavigation').legacyNavigation(workspaceId, writeDir)
    const records = new Map()
    // A nested target (or a Council opened by ID) can be outstanding even
    // when its parent has already converted. Probe only indexed legacy keys.
    let hint = null
    const readHint = (type, id) => {
      if (!hint) {
        hint = db.prepare(`
          SELECT entry FROM edge WHERE parent_type = ? AND parent_id = ? AND parent_run = ''
            AND key LIKE 'legacy:%' LIMIT 1
        `)
      }
      return hint.get(type, id)
    }
    const record = (node, legacyId) => {
      const key = node.type + ':' + node.id
      if (!records.has(key)) {
        try {
          const state = groups.group(node.type, node.id).read()
          const pending = !state && (legacyId || JSON.parse(readHint(node.type, node.id)?.entry || '{}').legacyId)
          records.set(key, { state: pending ? legacy.read(node, pending) : state, published: Boolean(state) })
        } catch { records.set(key, null) }
      }
      return records.get(key)
    }
    const exists = node => node.type === 'session' ? contains(node.id) : Boolean(record(node)?.state)
    const visible = ({ parent, child, entry }) => {
      if (entry.legacyId && record(parent, entry.legacyId)?.published) return false
      return exists(parent) && exists(child)
    }
    const makeNeighbors = snapshotNavigation(db)
    const select = (reverse, recursive) => {
      const neighbors = makeNeighbors(reverse)
      return target => traverse(workspaceId, db, { exists, visible }, status, identity(workspaceId, target),
        reverse, recursive, MAX_DEPTH, MAX_EDGES, neighbors)
    }
    return visit({
      ancestors: select(true, true),
      parents: select(true, false),
      members: select(false, false),
      state: node => record(node)?.state,
      contains,
    })
  }
  const readLineage = visit => cache.snapshot((db, status) => {
    const children = adjacent(db, false)
    const members = target => {
      const node = identity(workspaceId, target)
      if (node.type !== 'session' || !node.runId) throw invalid('Expected a parent turn')
      const rows = children(node, false, MAX_EDGES + 1)
      return {
        truncated: rows.length > MAX_EDGES,
        edges: rows.slice(0, MAX_EDGES).map(row => ({
          child: identity(workspaceId, { type: row.child_type, id: row.child_id, runId: row.child_run || null }),
          entry: JSON.parse(row.entry),
        })),
      }
    }
    return visit({ ...status, members })
  })
  const reconcile = (force = false, sessions = []) => {
    try {
      const result = cache.reconcile(force, [...sessions].map(id => ({ node: { type: 'session', id } })))
      bumpStamp(workspaceId)
      return { workspaceId, ...result, partial: Boolean(result.failures || result.active) }
    } catch (error) {
      return { workspaceId, partial: true, error: error.code || 'index_unavailable' }
    }
  }
  return {
    navigation,
    version: cache.version,
    readLineage,
    members: query(false, false),
    parents: query(true, false),
    ancestors: query(true, true),
    descendants: query(false, true),
    reconcile,
    rebuild: () => reconcile(true),
    refreshGroup: target => {
      const node = identity(workspaceId, target)
      if (node.type === 'session') throw invalid('Expected a group')
      cache.refresh({ node })
      bumpStamp(workspaceId)
    },
  }
}

const report = error => process.stderr.write(`relationship index: ${error.code || error.message}\n`)

// Preserve the file operation's result and exceptions, even if the derived
// cache is busy or offline. A failed refresh leaves its intent for repair.
const withRelationshipWrite = (workspaceId, writeDir, source, write) => {
  let finish
  try {
    const cache = createCache(workspaceId, writeDir)
    finish = () => cache.refresh(source)
    finish = cache.begin(source)
  }
  catch (error) { report(error) }
  try { return write() }
  finally {
    try { finish?.() } catch (error) { report(error) }
    bumpStamp(workspaceId)
  }
}

const lineage = record => {
  const started = record?.lifecycleEvents?.find?.(item => item?.type === 'started')?.event
  const reviews = record?.mode === 'epic' && Array.isArray(record.epicReviews)
    ? record.epicReviews.map(review => review?.councilId).filter(Boolean) : []
  if (!reviews.length && !record?.parentSessionId && !record?.parentRunId && !started?.parentSessionId && !started?.parentRunId) return null
  return JSON.stringify([record.id, record.parentSessionId, record.parentRunId, record.childKind,
    record.delegationDetached, Boolean(record.localCommand), record.inherited,
    started?.parentSessionId, started?.parentRunId, started?.childKind, reviews])
}

const writeLineage = (file, previous, record, writeDir = config.writeDir) => {
  const write = () => writeJson(file, record)
  if (lineage(previous) === lineage(record)) return write()
  const [workspaceId, dir, id, ...rest] = path.relative(paths.workspacesDir(writeDir), file).split(path.sep)
  if (dir !== 'sessions') return write()
  const node = { type: 'session', id }
  if (rest.length === 2 && rest[0] === 'runs' && rest[1].endsWith('.json')) node.runId = rest[1].slice(0, -5)
  else if (rest.length !== 1 || rest[0] !== 'session.json') return write()
  return withRelationshipWrite(workspaceId, writeDir, { node }, write)
}

module.exports = { createRelationshipIndex, withRelationshipWrite, writeLineage, writeStamp }
