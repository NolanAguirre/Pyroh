const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')

const HANDOFF_TIMEOUT = 30000
const OWNER_DIR = os.tmpdir()
const OWNER_PREFIX = createHash('sha256').update(OWNER_DIR.toLowerCase()).digest('hex').slice(0, 16)
const pause = new Int32Array(new SharedArrayBuffer(4))
const now = () => Number(process.hrtime.bigint() / 1000000n)
const busy = () => Object.assign(new Error('File lock is busy'), { code: 'LOCK_BUSY' })
const invalid = () => Object.assign(new Error('Invalid or expired session lease'), { code: 'LOCK_PROTOCOL' })
const contended = error => (error.errcode & 255) === 5

// SQLite uses Windows file locks. Closing the connection or losing the process
// releases the lock, even when the process never runs its cleanup handlers.
const openExclusive = (file, timeout) => {
  const db = new DatabaseSync(file)
  try {
    db.exec(`PRAGMA busy_timeout = ${timeout}`)
    db.exec('BEGIN EXCLUSIVE')
    return db
  } catch (error) {
    db.close()
    if (contended(error)) throw busy()
    throw error
  }
}

const closeOnce = close => {
  let released = false
  return () => {
    if (released) return
    close()
    released = true
  }
}

// A PID alone can refer to a new process after a crash. Keep a unique, empty
// file locked for this process lifetime so a reused PID cannot revive a lease.
const marker = id => path.join(OWNER_DIR, `harness-owner-${id}.lock`)
let current
const identity = (pid = process.pid) => {
  if (pid !== process.pid) return null
  if (current) return current
  const id = `${OWNER_PREFIX}-${randomUUID()}`
  const file = marker(id)
  const db = openExclusive(file, 0)
  process.once('exit', () => {
    db.close()
    try { fs.unlinkSync(file) } catch {}
  })
  current = id
  return id
}

const ownerAlive = ({ pid, identity: id }) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  if (id && id === current && pid === process.pid) return true
  let alive = true
  try { process.kill(pid, 0) } catch (error) { alive = error.code !== 'ESRCH' }
  if (!id) return alive
  if (typeof id !== 'string' || !/^[a-f0-9]{16}-[a-f0-9-]{36}$/.test(id)) return false
  // A worker with a different TEMP directory cannot probe our local marker.
  if (!id.startsWith(`${OWNER_PREFIX}-`)) return alive
  const file = marker(id)
  try {
    fs.statSync(file)
    const db = openExclusive(file, 0)
    db.close()
  } catch (error) {
    if (error.code === 'ENOENT') return false
    if (error.code === 'LOCK_BUSY') return alive
    throw error
  }
  try { fs.unlinkSync(file) } catch {}
  return false
}

// Ordinary locks keep the exclusive transaction open. Shareable locks use
// short transactions on the same file to admit or retire individual owners.
const update = (file, change) => {
  const db = openExclusive(file, 1000)
  try {
    const result = change(db)
    db.exec('COMMIT')
    return result
  } finally { db.close() }
}

const addOwner = (db, file) => {
  const id = randomUUID()
  db.prepare('INSERT INTO leases (id, pid, identity) VALUES (?, ?, ?)').run(id, process.pid, identity())
  return {
    pipes: { control: file, status: id },
    handoff: () => update(file, state => {
      const ticket = randomUUID()
      const result = state.prepare(`
        INSERT INTO leases (id, expires_at)
        SELECT ?, ? FROM leases WHERE id = ?
      `).run(ticket, Date.now() + HANDOFF_TIMEOUT, id)
      if (!result.changes) throw invalid()
      const cancel = () => update(file, state => {
        state.prepare('DELETE FROM leases WHERE id = ? AND pid IS NULL').run(ticket)
      })
      return { control: file, status: ticket, cancel }
    }),
    release: closeOnce(() => update(file, state => {
      state.prepare('DELETE FROM leases WHERE id = ?').run(id)
    })),
  }
}

const join = (pipes, file = pipes?.control, inherited = false) => {
  if (typeof file !== 'string' || typeof pipes?.control !== 'string' ||
      path.relative(file, pipes.control) || typeof pipes.status !== 'string') throw invalid()
  return update(path.resolve(file), db => {
    const owner = db.prepare('SELECT * FROM leases WHERE id = ?').get(pipes.status)
    if (!owner) throw invalid()
    if (inherited) {
      if (!(owner.expires_at > Date.now())) throw invalid()
      db.prepare('DELETE FROM leases WHERE id = ?').run(owner.id)
    } else if (!ownerAlive(owner)) throw invalid()
    return addOwner(db, path.resolve(file))
  })
}

const attempt = (file, timeout, shareable) => {
  const db = openExclusive(file, timeout)
  let held = false
  try {
    const sessions = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'leases'").get()
    if (sessions) {
      const owners = db.prepare('SELECT * FROM leases').all()
      if (owners.some(owner => owner.pid ? ownerAlive(owner) : owner.expires_at > Date.now())) throw busy()
    }
    if (!shareable) {
      held = true
      return { pipes: null, release: closeOnce(() => db.close()) }
    }
    if (sessions) db.exec('DELETE FROM leases')
    else db.exec('CREATE TABLE leases (id TEXT PRIMARY KEY, pid INTEGER, identity TEXT, expires_at INTEGER)')
    const lease = addOwner(db, file)
    db.exec('COMMIT')
    return lease
  } finally {
    if (!held) db.close()
  }
}

const acquire = (file, { nonblock, timeout, shareable }) => {
  const deadline = now() + (nonblock ? 0 : timeout)
  for (;;) {
    try { return attempt(path.resolve(file), Math.max(0, deadline - now()), shareable) }
    catch (error) {
      const remaining = deadline - now()
      if (error.code !== 'LOCK_BUSY' || remaining <= 0) throw error
      Atomics.wait(pause, 0, 0, Math.min(10, remaining))
    }
  }
}

module.exports = { acquire, join, identity, ownerAlive }
