import { constants } from 'node:fs'
import { chmod, lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export const createTurnQueue = stateDir => {
  const directory = join(stateDir, 'queue')
  const validName = name => /^\d{20}-[0-9a-f-]{36}\.json$/.test(name)
  const pathFor = name => {
    if (!validName(name)) throw new Error('Invalid queue filename')
    return join(directory, name)
  }
  const syncDirectory = async path => {
    const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  }
  const write = async job => {
    const temporary = join(directory, `.${randomUUID()}.tmp`)
    let handle
    try {
      handle = await open(temporary, 'wx', 0o600)
      await handle.writeFile(JSON.stringify(job))
      await handle.sync()
      await handle.close()
      handle = null
      await rename(temporary, pathFor(job.name))
      await syncDirectory(directory)
    } finally {
      await handle?.close()
      await unlink(temporary).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
    }
  }
  const remove = async name => {
    await unlink(pathFor(name)).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    await syncDirectory(directory)
  }
  const initialize = async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const stat = await lstat(directory)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe queue directory')
    await chmod(directory, 0o700)
    await syncDirectory(stateDir)
    const jobs = []
    for (const name of (await readdir(directory)).sort()) {
      if (/^\.[0-9a-f-]{36}\.tmp$/.test(name)) {
        await unlink(join(directory, name))
        continue
      }
      if (!validName(name)) continue
      let handle
      try {
        handle = await open(pathFor(name), constants.O_RDONLY | constants.O_NOFOLLOW)
        const entry = await handle.stat()
        if (!entry.isFile() || (entry.mode & 0o077)) throw new Error('Unsafe queue file permissions')
        const job = JSON.parse(await handle.readFile('utf8'))
        const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
        if (job.name !== name || job.version !== 1 || !['queued', 'running', 'interrupted'].includes(job.state) || ![job.accountId, job.sessionId, job.conversationId, job.userId, job.assistantId].every(uuid) || !job.settings || typeof job.settings.model !== 'string') throw new Error('Invalid queue record')
        jobs.push(job)
      } catch (error) {
        if (error.code && !['ELOOP'].includes(error.code)) throw error
        // Corrupt records cannot authorize execution. Keep them for inspection.
        await rename(pathFor(name), join(directory, `${name}.invalid-${randomUUID()}`))
        console.error('ChatGPT ignored an unsafe or invalid queue record')
      } finally {
        await handle?.close()
      }
    }
    await syncDirectory(directory)
    return jobs
  }
  return { initialize, write, remove }
}
