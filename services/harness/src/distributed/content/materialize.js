const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const config = require('../../config')
const paths = require('../../store/paths')
const { services } = require('../runtime')
const { DEFAULTS, validateContract } = require('../contracts')
const blobs = require('../http/blobs')
const { demand, relative } = require('./manifest')

const materialize = async ({ workspaceId, relativePath, blob }) => {
  validateContract('uuid', workspaceId)
  relative(relativePath)
  validateContract('digest', blob?.hash)
  demand(Number.isSafeInteger(blob.bytes) && blob.bytes >= 0 && blob.bytes <= DEFAULTS.maxFileBytes, 'Invalid blob size')
  const entity = services().identities.resolveEntity(workspaceId)
  demand(entity?.kind === 'workspace' && /^w_[a-zA-Z0-9_]+$/.test(entity.localId), 'Unknown local workspace')
  const workspace = JSON.parse(await fs.readFile(paths.workspaceFile(entity.localId, config.writeDir), 'utf8'))
  demand(workspace.id === entity.localId && typeof workspace.cwd === 'string', 'Workspace is unavailable')
  const root = await fs.realpath(workspace.cwd)
  const handles = []
  let staging
  let output
  const pinned = handle => `/proc/self/fd/${handle.fd}`
  const directory = async filename => {
    // Directory descriptors prevent a later symlink substitution from changing
    // where child operations resolve. Fail closed without Linux procfs support.
    const handle = await fs.open(filename, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    handles.push(handle)
    demand((await handle.stat()).isDirectory(), 'Expected a directory')
    return handle
  }
  try {
    let parent = await directory(root)
    demand(await fs.realpath(pinned(parent)) === root, 'Workspace root changed')
    const parts = relativePath.split('/')
    const name = parts.pop()
    for (const part of parts) {
      const child = `${pinned(parent)}/${part}`
      try { await fs.mkdir(child, { mode: 0o700 }) }
      catch (error) { if (error.code !== 'EEXIST') throw error }
      parent = await directory(child)
    }
    const destination = `${pinned(parent)}/${name}`
    try {
      await fs.lstat(destination)
      return { ok: false, reason: 'content_conflict' }
    } catch (error) { if (error.code !== 'ENOENT') throw error }
    staging = await fs.mkdtemp(`${pinned(parent)}/.harness-content-`)
    await fs.chmod(staging, 0o700)
    const staged = await directory(staging)
    const partial = `${pinned(staged)}/partial`
    const ready = `${pinned(staged)}/ready`
    output = await fs.open(partial, 'wx', 0o600)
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
    await fs.rename(partial, ready)
    const actualParent = await fs.realpath(pinned(parent))
    demand(actualParent === root || actualParent.startsWith(`${root}${path.sep}`), 'Destination escaped workspace')
    demand(await fs.realpath(workspace.cwd) === root, 'Workspace root changed')
    // POSIX rename overwrites. An atomic exclusive link publishes the verified
    // regular file and returns EEXIST if anyone created the destination first.
    try { await fs.link(ready, destination) }
    catch (error) {
      if (error.code === 'EEXIST') return { ok: false, reason: 'content_conflict' }
      throw error
    }
    await parent.sync()
    return { ok: true, relativePath, blob: { hash: blob.hash, bytes } }
  } finally {
    try { await output?.close() }
    finally {
      try { if (staging) await fs.rm(staging, { recursive: true, force: true }) }
      finally { await Promise.all(handles.map(handle => handle.close())) }
    }
  }
}

module.exports = { materialize }
