const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { randomUUID } = require('node:crypto')
const paths = require('../paths')
const { readJson, writeJson } = require('../jsonFile')
const { names, storagePath, invalid } = require('./layout')
const { createSources } = require('./relationshipSources')

// One disposable SQLite file per workspace. Keep its write lock independent
// of session listing, including during a repair of a large workspace.
const initialize = db => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS index_state (workspace_id TEXT PRIMARY KEY, failures INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS edge (
      key TEXT PRIMARY KEY,
      parent_type TEXT NOT NULL, parent_id TEXT NOT NULL, parent_run TEXT NOT NULL,
      child_type TEXT NOT NULL, child_id TEXT NOT NULL, child_run TEXT NOT NULL,
      entry TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS members ON edge (parent_type, parent_id, parent_run, child_type, child_id, child_run, key);
    CREATE INDEX IF NOT EXISTS parents ON edge (child_type, child_id, child_run, parent_type, parent_id, parent_run, key)
  `)
}

const transaction = (db, mode, action) => {
  db.exec(mode)
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

const createSink = db => {
  const insert = db.prepare('INSERT INTO edge VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  let failures = 0
  const failed = error => {
    if (error.code === 'ERR_SQLITE_ERROR') throw error
    failures++
  }
  const attempt = action => {
    try { action() } catch (error) { failed(error) }
  }
  const add = (parent, child, entry) => {
    insert.run(entry.key, parent.type, parent.id, parent.runId || '', child.type, child.id, child.runId || '', JSON.stringify(entry))
  }
  const clearLineage = node => {
    const reviews = "DELETE FROM edge WHERE parent_type = 'session' AND parent_id = ? AND child_type = 'council'"
    if (node.runId) db.prepare(`${reviews} AND parent_run = ?`).run(node.id, node.runId)
    else db.prepare(reviews).run(node.id)
    const sql = "DELETE FROM edge WHERE child_type = 'session' AND child_id = ? AND parent_type = 'session'"
    if (node.runId) db.prepare(`${sql} AND child_run = ?`).run(node.id, node.runId)
    else db.prepare(sql).run(node.id)
  }
  const clearReferences = (parent, target) => {
    const sql = 'DELETE FROM edge WHERE parent_type = ? AND parent_id = ?'
    if (target) db.prepare(`${sql} AND child_type = ? AND child_id = ?`).run(parent.type, parent.id, target.type, target.id)
    else db.prepare(sql).run(parent.type, parent.id)
  }
  return { attempt, failed, add, clearLineage, clearReferences, failures: () => failures }
}

const busyWriter = pid => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0) } catch (error) { return error.code !== 'ESRCH' }
  return true
}

const createCache = (workspaceId, writeDir) => {
  const sources = createSources(workspaceId, writeDir)
  const locate = (...parts) => storagePath(writeDir, path.join(paths.workspaceDir(workspaceId, writeDir), ...parts))
  const pending = (...parts) => locate('.relationship-pending', ...parts)
  const database = () => locate('relationships-v1.sqlite')
  const authorize = () => {
    if (readJson(locate('workspace.json'))?.id !== workspaceId) throw invalid('Relationship workspace not found')
  }

  const connect = (action, readOnly = false) => {
    authorize()
    const file = database()
    for (const suffix of ['-journal', '-wal', '-shm']) storagePath(writeDir, file + suffix)
    const db = new DatabaseSync(file, { readOnly })
    try {
      db.exec('PRAGMA busy_timeout = 50')
      if (!readOnly && !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'index_state'").get()) {
        db.exec('PRAGMA journal_mode = WAL')
        transaction(db, 'BEGIN IMMEDIATE', () => initialize(db))
      }
      return action(db)
    } finally { db.close() }
  }

  // Seed preparation review navigation and outstanding legacy links once
  // for existing derived indexes. The on-disk group format is unchanged.
  const state = db => db.prepare('PRAGMA user_version').get().user_version >= 1
    && db.prepare('SELECT failures FROM index_state WHERE workspace_id = ?').get(workspaceId)
  const removeEmptyQueue = () => {
    try { fs.rmdirSync(pending()) } catch (error) {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error
    }
  }
  const forget = file => {
    try { fs.unlinkSync(file) } catch (error) { if (error.code !== 'ENOENT') throw error }
    removeEmptyQueue()
  }

  // Acquire SQLite's writer lock before reading sources. A concurrent file
  // writer either precedes this snapshot or replays its source after commit.
  const synchronize = (db, force, changes = []) => {
    const current = state(db)
    if (!force && current && !changes.length && !fs.existsSync(pending())) return { failures: current.failures }
    const done = []
    const result = transaction(db, 'BEGIN IMMEDIATE', () => {
      const prior = state(db)
      const rebuild = force || !prior
      const sink = createSink(db)
      let active = false
      const repairs = new Map(changes.map(source => [JSON.stringify(source), source]))
      for (const name of names(pending())) {
        const file = pending(name)
        const temp = /^\.[a-f0-9-]+\.json\.(\d+)\.\d+\.tmp$/.exec(name)
        if (temp) {
          if (!busyWriter(Number(temp[1]))) done.push(file)
          continue
        }
        if (!name.endsWith('.json')) continue
        sink.attempt(() => {
          const marker = readJson(file)
          if (!marker) return
          if (busyWriter(marker.pid)) active = true
          else done.push(file)
          repairs.set(JSON.stringify(marker.source), marker.source)
        })
      }
      if (rebuild) {
        db.exec('DELETE FROM edge')
        db.exec('DELETE FROM index_state')
        sources.scan(sink)
        db.exec('PRAGMA user_version = 1')
      } else {
        for (const source of repairs.values()) sink.attempt(() => sources.replace(sink, source))
      }
      const failures = (rebuild ? 0 : prior.failures) + sink.failures()
      db.prepare('INSERT OR REPLACE INTO index_state VALUES (?, ?)').run(workspaceId, failures)
      return { rebuilt: rebuild, repaired: rebuild ? 0 : repairs.size, failures, active }
    })
    for (const file of done) forget(file)
    if (!done.length && fs.existsSync(pending())) removeEmptyQueue()
    if (fs.existsSync(pending())) result.active = true
    return result
  }

  const reconcile = (force, changes) => connect(db => synchronize(db, force, changes))
  const read = action => connect(db => {
    const status = synchronize(db, false)
    return transaction(db, 'BEGIN', () => {
      const snapshot = state(db)
      if (!snapshot) throw new Error('Missing relationship snapshot')
      return action(db, sources, { ...status, failures: snapshot.failures, active: fs.existsSync(pending()) })
    })
  })

  const refresh = source => connect(db => transaction(db, 'BEGIN IMMEDIATE', () => {
    // Before the initial seed there is no snapshot to update. The first seed
    // will read this already published file, under the same writer lock.
    if (!state(db)) return
    const sink = createSink(db)
    sources.replace(sink, source)
    if (sink.failures()) throw new Error('Incomplete relationship source')
  }))

  // A durable intent spans the file rename/unlink and the subsequent SQLite
  // commit. Repair can reread a live intent, but only its writer can clear it.
  const begin = source => {
    authorize()
    const file = pending(`${randomUUID()}.json`)
    try { writeJson(file, { pid: process.pid, source }) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      writeJson(file, { pid: process.pid, source })
    }
    return () => {
      try {
        refresh(source)
        forget(file)
      } catch (error) {
        writeJson(file, { source })
        throw error
      }
    }
  }
  // Reports and compact sidebar reads must never seed or repair the index.
  const snapshot = action => connect(db => transaction(db, 'BEGIN', () => {
    const current = state(db)
    if (!current) throw new Error('Missing relationship snapshot')
    return action(db, { failures: current.failures, active: fs.existsSync(pending()) })
  }), true)

  const version = () => {
    const file = database()
    return [file, file + '-wal', pending()].map(name => {
      const stat = fs.lstatSync(name, { bigint: true, throwIfNoEntry: false })
      return stat && [stat.ino, stat.mtimeNs, stat.size].join(':')
    }).join('/')
  }

  return { begin, read, snapshot, refresh, reconcile, version }
}

module.exports = { createCache }
