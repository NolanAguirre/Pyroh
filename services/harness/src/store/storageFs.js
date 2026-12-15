const fs = require('node:fs')
const { constants } = fs

const isWindows = process.platform === 'win32'
const hasProcFd = process.platform === 'linux'
const readFlags = isWindows ? 'r' : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

// Windows treats device names, alternate streams and trailing dots/spaces specially.
const validStorageName = name => !isWindows || (
  !/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name) &&
  !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(name)
)

// Windows cannot open a directory for fsync. File data is still synced before publication.
const syncDirectorySync = directory => {
  if (isWindows) return
  const fd = fs.openSync(directory, 'r')
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}

const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino
const unsafePath = () => Object.assign(new Error('Unsafe storage path'), { code: 'ELOOP' })
const regular = stat => {
  if (!stat.isFile()) throw unsafePath()
  return stat
}

// Without O_NOFOLLOW, compare the named object on both sides of open with
// the actual handle before using it. Use full-width file IDs on Windows.
const openReadOnly = async file => {
  if (!isWindows) return fs.promises.open(file, readFlags)
  const before = regular(await fs.promises.lstat(file, { bigint: true }))
  const handle = await fs.promises.open(file, readFlags)
  try {
    const opened = regular(await handle.stat({ bigint: true }))
    const named = regular(await fs.promises.lstat(file, { bigint: true }))
    if (!sameFile(before, opened) || !sameFile(opened, named)) throw unsafePath()
    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

const assertNamedFile = (file, fd) => {
  const opened = regular(fs.fstatSync(fd, { bigint: true }))
  const named = regular(fs.lstatSync(file, { bigint: true }))
  if (!sameFile(opened, named)) throw unsafePath()
  return opened
}

const openRegularSync = (file, { create = false } = {}) => {
  if (!isWindows) {
    const flags = create ? constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK : readFlags
    return fs.openSync(file, flags, 0o600)
  }
  const before = fs.lstatSync(file, { bigint: true, throwIfNoEntry: !create })
  if (before) regular(before)
  const fd = fs.openSync(file, create ? (before ? 'r+' : 'wx+') : 'r', 0o600)
  try {
    const opened = assertNamedFile(file, fd)
    if (before && !sameFile(before, opened)) throw unsafePath()
    return fd
  } catch (error) {
    fs.closeSync(fd)
    throw error
  }
}

module.exports = { isWindows, hasProcFd, validStorageName, syncDirectorySync, sameFile, openReadOnly, openRegularSync, assertNamedFile }
