const fs = require('node:fs')
const path = require('node:path')
const { homedir } = require('node:os')
const { randomUUID } = require('node:crypto')

const DEEPSEEK_QUEUE_DIR = process.env.DEEPSEEK_QUEUE_DIR
const directory = DEEPSEEK_QUEUE_DIR || path.join(homedir(), '.harness', 'deepseek')
const jobs = path.join(directory, 'jobs')
const lock = path.join(directory, 'worker.lock')

const privateDirectory = target => {
  fs.mkdirSync(target, { recursive: true, mode: 0o700 })
  const info = fs.lstatSync(target)
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o022)))) {
    throw new Error('Unsafe DeepSeek queue directory')
  }
}

const syncDirectory = target => {
  if (process.platform === 'win32') return
  const fd = fs.openSync(target, 'r')
  try {
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

const write = (file, value, durable) => {
  const temporary = path.join(path.dirname(file), `.${randomUUID()}.tmp`)
  const fd = fs.openSync(temporary, 'wx', 0o600)
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(value))
      if (durable) fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(temporary, file)
    if (durable) syncDirectory(path.dirname(file))
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

const read = (file, limit) => {
  let fd
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const info = fs.fstatSync(fd)
    if (!info.isFile() || info.size > limit ||
      (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
      throw new Error('Unsafe DeepSeek file')
    }
    const value = JSON.parse(fs.readFileSync(fd, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid DeepSeek file')
    return value
  } catch (error) {
    if (error.code === 'ENOENT') return null
    // JSON parse errors can include the bridge token or a transcript fragment.
    throw new Error('Cannot read private DeepSeek file')
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

const processIdentity = pid => {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    return `${fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}-${start}`
  } catch {
    return 'unknown'
  }
}

const alive = (pid, identity) => {
  try {
    process.kill(pid, 0)
  } catch (error) {
    return error.code !== 'ESRCH'
  }
  const current = processIdentity(pid)
  return current === 'unknown' || identity === 'unknown' || current === identity
}

// Publish a populated directory in one rename. A competing recovery can only
// unlink the exact dead owner's marker, never its replacement.
const acquire = () => {
  if (!path.isAbsolute(directory)) throw new Error('DEEPSEEK_QUEUE_DIR must be absolute')
  privateDirectory(directory)
  privateDirectory(jobs)
  const candidate = fs.mkdtempSync(path.join(directory, '.worker-'))
  const marker = `${process.pid}.${processIdentity(process.pid)}.${randomUUID()}`
  const claim = () => fs.renameSync(candidate, lock)
  try {
    fs.writeFileSync(path.join(candidate, marker), '', { mode: 0o600 })
    try {
      claim()
    } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST', 'EPERM'].includes(error.code)) throw error
      const owners = fs.readdirSync(lock)
      const [pid, identity] = owners[0]?.split('.') || []
      if (owners.length !== 1 || !/^[1-9]\d*$/.test(pid) || alive(Number(pid), identity)) {
        throw new Error('DeepSeek queue already in use')
      }
      fs.unlinkSync(path.join(lock, owners[0]))
      fs.rmdirSync(lock)
      claim()
    }
  } finally {
    fs.rmSync(candidate, { recursive: true, force: true })
  }
  return () => {
    fs.unlinkSync(path.join(lock, marker))
    fs.rmdirSync(lock)
  }
}

const list = () => {
  const ids = []
  for (const file of fs.readdirSync(jobs)) {
    if (/^\.[0-9a-f-]{36}\.tmp$/.test(file)) fs.unlinkSync(path.join(jobs, file))
    else if (file.endsWith('.json')) ids.push(file.slice(0, -5))
  }
  syncDirectory(directory)
  return ids
}

const jobPath = id => path.join(jobs, `${id}.json`)
const load = id => read(jobPath(id), 4 * 1024 * 1024)
const save = record => write(jobPath(record.request.jobId), record, true)
const remove = id => {
  fs.rmSync(jobPath(id), { force: true })
  syncDirectory(jobs)
}
const bridge = () => read(path.join(directory, 'runpod.json'), 16384)
const status = value => write(path.join(directory, 'status.json'), value, false)

module.exports = { acquire, list, load, save, remove, bridge, status }
