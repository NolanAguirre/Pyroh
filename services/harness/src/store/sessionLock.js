const fs = require('fs')
const path = require('path')
const paths = require('./paths')
const fileLock = require('./fileLock')

const HARNESS_LOCK_FILE = process.env.HARNESS_LOCK_FILE
const HARNESS_LOCK_CONTROL = process.env.HARNESS_LOCK_CONTROL
const HARNESS_LOCK_STATUS = process.env.HARNESS_LOCK_STATUS
const windowsLock = process.platform === 'win32' ? require('./windowsLock') : null
const held = new Map()
let inheritedClaimed = false
delete process.env.HARNESS_LOCK_FILE
delete process.env.HARNESS_LOCK_CONTROL
delete process.env.HARNESS_LOCK_STATUS

const identity = (pid = process.pid) => {
  if (windowsLock) return windowsLock.identity(pid)
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    return `${fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${start}`
  } catch { return null }
}

const ownerAlive = (owner) => {
  if (!owner?.pid) return false
  if (windowsLock) return windowsLock.ownerAlive(owner)
  if (owner.identity) return identity(owner.pid) === owner.identity
  try { process.kill(owner.pid, 0); return true } catch (err) { return err.code === 'EPERM' }
}

// Keep the lock path stable across handoff and concurrent acquisitions.
const lockPath = (sessionId, writeDir) => path.join(paths.sessionDir(sessionId, writeDir), 'session.lock')

const holds = (sessionId, writeDir) => held.has(lockPath(sessionId, writeDir))

const acquire = (sessionId, writeDir, { exclusive = false, sharedLease = null } = {}) => {
  const file = lockPath(sessionId, writeDir)
  if (held.has(file)) {
    const existing = held.get(file)
    if (exclusive || existing.exclusive) {
      throw Object.assign(new Error(`Session ${sessionId} is busy`), { status: 409 })
    }
    return existing
  }
  if (!fs.existsSync(paths.sessionFile(sessionId, writeDir))) throw new Error(`session not found: ${sessionId}`)
  const inherited = !inheritedClaimed && HARNESS_LOCK_FILE && (windowsLock
    ? !path.relative(file, HARNESS_LOCK_FILE)
    : HARNESS_LOCK_FILE === file)
  if (!inherited && !sharedLease) {
    let owner
    try { owner = JSON.parse(fs.readFileSync(paths.daemonPid(sessionId, writeDir), 'utf8')) } catch (err) { if (err.code !== 'ENOENT') throw err }
    if (owner?.pid && owner.pid !== process.pid) {
      if (ownerAlive(owner)) {
        const err = new Error(`Session ${sessionId} already has an active run`)
        err.status = 409
        throw err
      }
    }
  }
  let lease
  try {
    if (sharedLease) lease = fileLock.fromPipes(sharedLease, file)
    else if (inherited) {
      const pipes = HARNESS_LOCK_CONTROL && HARNESS_LOCK_STATUS
        ? { control: HARNESS_LOCK_CONTROL, status: HARNESS_LOCK_STATUS } : null
      lease = windowsLock ? windowsLock.join(pipes, file, true) : fileLock.fromDescriptors(3, 4, pipes)
    } else lease = fileLock.acquire(file, { nonblock: true, shareable: true })
  } catch (cause) {
    const busy = cause.code === 'LOCK_BUSY'
    throw Object.assign(new Error(busy ? `Session ${sessionId} already has an active run` : `Cannot lock session: ${cause.message}`), { status: busy ? 409 : 500 })
  }
  if (inherited) inheritedClaimed = true
  let transferred = false
  const lock = {
    exclusive,
    share: () => {
      if (!lease.pipes) throw new Error('Session lock has no shareable lease')
      transferred = true
      return lease.pipes
    },
    spawnOptions: () => {
      transferred = true
      const pipes = windowsLock ? lease.handoff() : lease.pipes
      const stdio = ['ignore', 'ignore', 'ignore']
      if (!windowsLock) stdio.push(lease.fd, lease.statusFd)
      return {
        stdio,
        ...(windowsLock ? { cancelHandoff: pipes.cancel } : {}),
        env: {
          ...process.env, HARNESS_LOCK_FILE: windowsLock ? path.resolve(file) : file,
          ...(pipes ? { HARNESS_LOCK_CONTROL: pipes.control, HARNESS_LOCK_STATUS: pipes.status } : {}),
        },
      }
    },
    release: () => {
      if (held.get(file) !== lock) return
      if (!windowsLock) held.delete(file)
      lease.release({ wait: !transferred && !sharedLease })
      if (windowsLock) held.delete(file)
    },
  }
  held.set(file, lock)
  return lock
}

module.exports = { acquire, holds, identity, ownerAlive }
