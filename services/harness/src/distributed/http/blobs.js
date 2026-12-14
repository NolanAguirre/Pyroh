const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const config = require('../../config')

const validateHash = hash => {
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) {
    throw Object.assign(new Error('Invalid SHA-256 hash'), { code: 'invalid_contract', status: 400 })
  }
  return hash
}

const syncDirectory = async directory => {
  const handle = await fs.open(directory, 'r')
  try { await handle.sync() } finally { await handle.close() }
}

const createBlobStore = ({ writeDir = config.writeDir } = {}) => {
  const directory = path.join(writeDir, 'distributed', 'content')
  const filename = hash => path.join(directory, validateHash(hash))

  // Accept bytes, UTF-8 text, or an iterable/async iterable of byte chunks.
  // Even an existing digest is rehashed before accepting the supplied content.
  const put = async (expectedHash, content) => {
    const destination = filename(expectedHash)
    const source = typeof content === 'string' || content instanceof Uint8Array ? [content] : content
    if (!source || (!source[Symbol.iterator] && !source[Symbol.asyncIterator])) {
      throw Object.assign(new Error('Invalid blob content'), { code: 'invalid_contract', status: 400 })
    }
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    const temporary = path.join(directory, `.tmp-${randomUUID()}`)
    let handle
    let bytes = 0
    const digest = createHash('sha256')
    try {
      handle = await fs.open(temporary, 'wx', 0o600)
      for await (const chunk of source) {
        if (typeof chunk !== 'string' && !(chunk instanceof Uint8Array)) {
          throw Object.assign(new Error('Invalid blob chunk'), { code: 'invalid_contract', status: 400 })
        }
        const buffer = Buffer.from(chunk)
        digest.update(buffer)
        bytes += buffer.length
        await handle.writeFile(buffer)
      }
      if (digest.digest('hex') !== expectedHash) {
        throw Object.assign(new Error('Blob SHA-256 mismatch'), { code: 'hash_mismatch', status: 400 })
      }
      await handle.sync()
      await handle.close()
      handle = null
      await fs.rename(temporary, destination)
      await syncDirectory(directory)
      await syncDirectory(path.dirname(directory))
      await syncDirectory(writeDir)
      return { hash: expectedHash, bytes }
    } finally {
      try { await handle?.close() } finally { await fs.rm(temporary, { force: true }) }
    }
  }

  const has = async hash => {
    try { return (await fs.stat(filename(hash))).isFile() }
    catch (error) {
      if (error.code === 'ENOENT') return false
      throw error
    }
  }

  const open = async hash => {
    const handle = await fs.open(filename(hash), 'r')
    return handle.createReadStream({ autoClose: true })
  }

  // Transfer/materialization callers must not follow symlinks or block opening
  // a FIFO if private blob storage contains an unexpected filesystem object.
  const openRegular = async (hash, { start, end, byteLength } = {}) => {
    const handle = await fs.open(filename(hash), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || byteLength !== undefined && stat.size !== byteLength) {
        throw Object.assign(new Error('Blob is not a regular file'), { code: 'content_invalid', status: 400 })
      }
      return handle.createReadStream({ autoClose: true, start, end })
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  const remove = async hash => {
    try { await fs.unlink(filename(hash)) }
    catch (error) {
      if (error.code === 'ENOENT') return false
      throw error
    }
    await syncDirectory(directory)
    return true
  }

  return { put, has, open, openRegular, remove }
}

let store
const defaultStore = () => {
  store ||= createBlobStore()
  return store
}
const put = (expectedHash, content) => defaultStore().put(expectedHash, content)
const has = hash => defaultStore().has(hash)
const open = hash => defaultStore().open(hash)
const openRegular = (hash, options) => defaultStore().openRegular(hash, options)
const remove = hash => defaultStore().remove(hash)

module.exports = { createBlobStore, put, has, open, openRegular, remove }
