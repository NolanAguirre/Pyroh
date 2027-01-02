const { randomUUID } = require('node:crypto')
const { constants } = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')
const { httpError, resolveUploadDirectory } = require('./fileSystem')

const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino
const changed = () => httpError(409, 'Upload destination changed')

const openUploadFile = async (destination) => {
  const { root, dir, stat } = await resolveUploadDirectory(destination)
  // Pin the directory on Linux so replacing a parent with a symlink cannot
  // redirect creation, publication or cleanup.
  const directory = process.platform === 'linux'
    ? await fs.open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    : null
  const parent = directory ? `/proc/self/fd/${directory.fd}` : dir
  const temporary = path.join(parent, `.editor-upload-${randomUUID()}`)
  const target = path.join(parent, destination.name)
  let output
  let original

  const checkParent = async () => {
    if (await fs.realpath(parent) !== dir || !sameFile(stat, await fs.stat(parent, { bigint: true }))) {
      throw changed()
    }
  }

  const temporaryStat = async () => {
    const current = await fs.lstat(temporary, { bigint: true })
    if (!current.isFile() || (original && !sameFile(original, current))) throw changed()
    return current
  }

  const dispose = async () => {
    try {
      if (!output) return
      await output.close().catch(console.error)
      if (!directory) await checkParent()
      await temporaryStat()
      await fs.unlink(temporary)
    } catch (err) {
      if (err.code !== 'ENOENT') console.error(err)
    } finally {
      await directory?.close().catch(console.error)
    }
  }

  try {
    await checkParent()
    output = await fs.open(temporary, 'wx', 0o600)
    original = await output.stat({ bigint: true })
  } catch (err) {
    await dispose()
    throw err
  }

  const append = async (bytes, complete) => {
    await output.writeFile(bytes)
    if (!complete) return
    await output.close()
    const current = await resolveUploadDirectory(destination)
    if (current.root !== root || current.dir !== dir || !sameFile(stat, current.stat)) throw changed()
    await checkParent()
    const file = await temporaryStat()
    if (file.nlink !== 1n || file.size !== BigInt(destination.size)) throw changed()
  }

  // link creates the destination atomically and fails even for a dangling symlink.
  const publish = () => fs.link(temporary, target)
  return { append, publish, dispose }
}

module.exports = { openUploadFile }
