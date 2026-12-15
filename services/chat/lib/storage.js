import { constants } from 'node:fs'
import { chmod, lstat, mkdir, open, realpath } from 'node:fs/promises'
import { join, parse, resolve, sep } from 'node:path'

export const windows = process.platform === 'win32'
const directoryFlags = windows ? null : constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
const readFlags = windows ? 'r' : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const writeFlags = windows ? 'wx' : constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW

const unsafe = () => Object.assign(new Error('Unsafe storage path'), { code: 'ELOOP' })

// Windows has no O_NOFOLLOW. Reject junctions, symlinks and redirected ancestors.
const inspectWindowsPath = async path => {
  const stat = await lstat(path)
  if (stat.isSymbolicLink() || (await realpath(path)).toLowerCase() !== resolve(path).toLowerCase()) throw unsafe()
  return stat
}

// Linux can anchor child lookups to an open descriptor. Other hosts use native paths.
export const openDirectory = async (path, handles) => {
  if (windows) {
    const stat = await inspectWindowsPath(path)
    if (!stat.isDirectory()) throw Object.assign(new Error('Expected a directory'), { code: 'ENOTDIR' })
    return { path, stat }
  }
  const handle = await open(path, directoryFlags)
  handles.add(handle)
  return { path: process.platform === 'linux' ? `/proc/self/fd/${handle.fd}` : path, handle, stat: await handle.stat() }
}

const openFile = async (path, flags) => {
  if (!windows) return open(path, flags, 0o600)
  const before = flags === readFlags ? await inspectWindowsPath(path) : null
  if (before && (!before.isFile() || before.nlink !== 1)) throw unsafe()
  const handle = await open(path, flags)
  try {
    // Exclusive creation lets us inspect the new path before writing any data.
    const expected = before || await inspectWindowsPath(path)
    const actual = await handle.stat()
    if (!actual.isFile() || actual.nlink !== 1 || actual.dev !== expected.dev || actual.ino !== expected.ino) throw unsafe()
    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

export const openRead = path => openFile(path, readFlags)
export const openExclusive = path => openFile(path, writeFlags)

export const isPrivateFile = stat => stat.isFile() && stat.nlink === 1 && (windows || !(stat.mode & 0o077))

export const ensurePrivateDirectory = async directory => {
  if (windows) {
    const absolute = resolve(directory)
    let path = parse(absolute).root
    for (const part of absolute.slice(path.length).split(sep).filter(Boolean)) {
      path = join(path, part)
      await mkdir(path).catch(error => {
        if (error.code !== 'EEXIST') throw error
      })
      if (!(await inspectWindowsPath(path)).isDirectory()) throw unsafe()
    }
    return
  }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const stat = await lstat(directory)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw unsafe()
  await chmod(directory, 0o700)
}

export const syncDirectory = async path => {
  if (windows) return
  const handle = await open(path, directoryFlags)
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}
