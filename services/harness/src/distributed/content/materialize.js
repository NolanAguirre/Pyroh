const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const config = require('../../config')
const paths = require('../../store/paths')
const { hasProcFd, isWindows, sameFile, validStorageName } = require('../../store/storageFs')
const { services } = require('../runtime')
const { DEFAULTS, validateContract } = require('../contracts')
const blobs = require('../http/blobs')
const { demand, relative } = require('./manifest')

const materialize = async ({ workspaceId, relativePath, blob }) => {
  validateContract('uuid', workspaceId)
  relative(relativePath)
  const parts = relativePath.split('/')
  demand(parts.every(validStorageName), 'Invalid storage path')
  const name = parts.pop()
  validateContract('digest', blob?.hash)
  demand(Number.isSafeInteger(blob.bytes) && blob.bytes >= 0 && blob.bytes <= DEFAULTS.maxFileBytes, 'Invalid blob size')
  const entity = services().identities.resolveEntity(workspaceId)
  demand(entity?.kind === 'workspace' && /^w_[a-zA-Z0-9_]+$/.test(entity.localId), 'Unknown local workspace')
  const workspace = JSON.parse(await fs.readFile(paths.workspaceFile(entity.localId, config.writeDir), 'utf8'))
  demand(workspace.id === entity.localId && typeof workspace.cwd === 'string', 'Workspace is unavailable')
  const root = await fs.realpath(workspace.cwd)
  const handles = []
  let staging
  let staged
  let stagedFile
  let written
  let output
  // Linux pins lookups through procfs. Other platforms must revalidate
  // directory names, including junctions, after asynchronous operations.
  const checkedPath = async entry => {
    if (hasProcFd) return `/proc/self/fd/${entry.handle.fd}`
    const named = await fs.lstat(entry.filename, { bigint: true })
    demand(named.isDirectory() && sameFile(named, entry.stat) &&
      await fs.realpath(entry.filename) === entry.filename, 'Workspace directory changed')
    return entry.filename
  }
  const directory = async filename => {
    let handle
    if (!isWindows) {
      handle = await fs.open(filename, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
      handles.push(handle)
    }
    const stat = handle ? await handle.stat({ bigint: true }) : await fs.lstat(filename, { bigint: true })
    demand(stat.isDirectory(), 'Expected a directory')
    return { filename, handle, stat }
  }
  try {
    let parent = await directory(root)
    demand(await fs.realpath(await checkedPath(parent)) === root, 'Workspace root changed')
    for (const part of parts) {
      const child = path.join(await checkedPath(parent), part)
      try { await fs.mkdir(child, { mode: 0o700 }) }
      catch (error) { if (error.code !== 'EEXIST') throw error }
      parent = await directory(child)
    }
    const destination = path.join(await checkedPath(parent), name)
    try {
      await fs.lstat(destination)
      return { ok: false, reason: 'content_conflict' }
    } catch (error) { if (error.code !== 'ENOENT') throw error }
    staging = await fs.mkdtemp(path.join(await checkedPath(parent), '.harness-content-'))
    staged = await directory(staging)
    if (!isWindows) await staged.handle.chmod(0o700)
    const stagePath = await checkedPath(staged)
    const partial = path.join(stagePath, 'partial')
    const ready = path.join(stagePath, 'ready')
    output = await fs.open(partial, 'wx', 0o600)
    if (!hasProcFd) {
      written = await output.stat({ bigint: true })
      stagedFile = partial
    }
    const stream = await blobs.openRegular(blob.hash)
    const digest = createHash('sha256')
    let bytes = 0
    for await (const part of stream) {
      bytes += part.length
      demand(bytes <= blob.bytes, 'Blob size mismatch')
      digest.update(part)
      await output.writeFile(part)
    }
    demand(bytes === blob.bytes && digest.digest('hex') === blob.hash, 'Blob hash mismatch', 'hash_mismatch')
    await output.sync()
    await output.close()
    output = null
    await checkedPath(staged)
    await fs.rename(partial, ready)
    stagedFile = ready
    const actualParent = await fs.realpath(await checkedPath(parent))
    const fromRoot = path.relative(root, actualParent)
    demand(!path.isAbsolute(fromRoot) && fromRoot !== '..' && !fromRoot.startsWith(`..${path.sep}`), 'Destination escaped workspace')
    demand(await fs.realpath(workspace.cwd) === root, 'Workspace root changed')
    if (!hasProcFd) {
      await checkedPath(staged)
      const named = await fs.lstat(ready, { bigint: true })
      demand(named.isFile() && named.nlink === 1n && sameFile(written, named), 'Staged file changed')
      await checkedPath(parent)
    }
    // POSIX rename overwrites. An atomic exclusive link publishes the verified
    // regular file and returns EEXIST if anyone created the destination first.
    try { await fs.link(ready, destination) }
    catch (error) {
      if (error.code === 'EEXIST') return { ok: false, reason: 'content_conflict' }
      throw error
    }
    if (!isWindows) await parent.handle.sync()
    return { ok: true, relativePath, blob: { hash: blob.hash, bytes } }
  } finally {
    try { await output?.close() }
    finally {
      try {
        if (staging && hasProcFd) await fs.rm(staging, { recursive: true, force: true })
        else if (staged) {
          if (stagedFile) {
            await checkedPath(staged)
            const named = await fs.lstat(stagedFile, { bigint: true })
            demand(named.isFile() && sameFile(written, named), 'Staged file changed')
            await fs.unlink(stagedFile)
          }
          await fs.rmdir(await checkedPath(staged))
        }
      }
      finally { await Promise.all(handles.map(handle => handle.close())) }
    }
  }
}

module.exports = { materialize }
