import { constants } from 'node:fs'
import { chmod, lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export const createCredentials = directory => {
  let hostId
  const pathFor = key => {
    if (key !== 'host' && !/^[0-9a-f-]{36}$/i.test(key)) throw new Error('Invalid credential key')
    return join(directory, `${key}.json`)
  }
  const read = async key => {
    let handle
    try {
      handle = await open(pathFor(key), constants.O_RDONLY | constants.O_NOFOLLOW)
      const stat = await handle.stat()
      if (!stat.isFile() || (stat.mode & 0o077)) throw new Error('Unsafe credential file permissions')
      return JSON.parse(await handle.readFile('utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    } finally {
      await handle?.close()
    }
  }
  const write = async (key, value) => {
    const temporary = join(directory, `.${randomUUID()}.tmp`)
    let handle
    try {
      handle = await open(temporary, 'wx', 0o600)
      await handle.writeFile(JSON.stringify(value))
      await handle.sync()
      await handle.close()
      handle = null
      await rename(temporary, pathFor(key))
      const parent = await open(directory, 'r')
      try {
        await parent.sync()
      } finally {
        await parent.close()
      }
    } finally {
      await handle?.close()
      await unlink(temporary).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
    }
  }
  const remove = async key => {
    await unlink(pathFor(key)).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
  }
  const initialize = async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const stat = await lstat(directory)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe credential directory')
    await chmod(directory, 0o700)
    const saved = await read('host')
    if (saved && !/^urn:uuid:[0-9a-f-]{36}$/i.test(saved.id)) throw new Error('Invalid saved host identity')
    hostId = saved?.id || `urn:uuid:${randomUUID()}`
    if (!saved) await write('host', { id: hostId })
  }
  return { read, write, remove, initialize, hostId: () => hostId }
}
