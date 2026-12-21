import { randomUUID } from 'node:crypto'
import { mkdir, lstat, readlink, realpath } from 'node:fs/promises'
import { join, resolve, parse, sep } from 'node:path'
import { failure, requireUuid } from './errors.js'
import { openDirectory, openRead, windows } from './storage.js'

export const TEMP_PREFIX = '.chatgpt-'
const DELETED = '.deleted'
export const isPrivateName = name => {
  const value = windows || process.platform === 'darwin' ? name.toLowerCase() : name
  return value === DELETED || value.startsWith(TEMP_PREFIX)
}
const LINK_LIMIT = 40
const STEP_LIMIT = 1024
const PATH_LIMIT = 16384
// Preserve the tool and save errors while distinguishing failures for read-only requests.
const invalid = (message, readCode = 'file_denied') => Object.assign(failure(400, message, 'file_error'), { readCode })
export const checkRegular = stat => {
  if (!stat.isFile() || stat.nlink !== 1) {
    throw invalid('Only regular files without hard links are supported', stat.isFile() ? 'file_denied' : 'unsupported_file_type')
  }
}
const loop = () => Object.assign(new Error('Too many symbolic links'), { code: 'ELOOP' })
const outside = () => invalid('The symlink target is outside this workspace')
const identity = stat => `${stat.dev}:${stat.ino}`
const makeDirectory = async path => mkdir(path, { mode: 0o700 }).catch(error => {
  if (error.code !== 'EEXIST') throw error
})
const inspect = async path => lstat(path).catch(error => {
  if (error.code !== 'ENOENT') throw error
  return null
})

// Only the configured storage prefix may traverse outside the eventual workspace.
const storageDirectory = async (root, create, signal, handles) => {
  const anchor = await openDirectory(parse(root).root, handles)
  const stack = [anchor]
  let pending = root.slice(parse(root).root.length).split(sep).filter(Boolean)
  let links = 0
  let steps = 0
  const ascend = async () => {
    if (stack.length === 1) return
    const { handle } = stack.pop()
    await handle?.close()
    handles.delete(handle)
  }
  while (pending.length) {
    signal.throwIfAborted()
    if (++steps > STEP_LIMIT || pending.join('/').length > PATH_LIMIT) throw loop()
    const name = pending.shift()
    if (!name || name === '.') continue
    if (name === '..') {
      await ascend()
      continue
    }
    const path = join(stack.at(-1).path, name)
    const stat = await inspect(path)
    if (stat?.isSymbolicLink()) {
      if (windows) throw invalid('Storage directories cannot be symlinks or junctions')
      if (++links > LINK_LIMIT) throw loop()
      const target = await readlink(path)
      if (target.startsWith('/')) while (stack.length > 1) await ascend()
      pending = [...target.split('/'), ...pending]
      continue
    }
    if (!stat && create) await makeDirectory(path)
    stack.push(await openDirectory(path, handles))
  }
  return stack.at(-1)
}

// Reserve a new directory for each move so rename cannot replace an earlier version.
const prepareDeletion = async (workspace, parts, signal, handles) => {
  let directory = workspace
  const descend = async (name, existing = false) => {
    signal.throwIfAborted()
    const path = join(directory.path, name)
    if (existing) await makeDirectory(path)
    else await mkdir(path, { mode: 0o700 })
    directory = await openDirectory(path, handles)
  }
  await descend(DELETED, true)
  await descend(randomUUID())
  for (const name of parts.slice(0, -1)) await descend(name)
  const basename = parts.at(-1)
  const filename = `${basename}${DELETED}`
  if (Buffer.byteLength(filename) <= 255) return join(directory.path, filename)
  await descend(basename)
  return join(directory.path, `content${DELETED}`)
}

export const createWorkspacePaths = root => {
  const rootPath = resolve(root)
  const within = async (accountId, workspaceId, parts, createParents, signal, operation, createWorkspace = true, intent = 'directory') => {
    const handles = new Set()
    try {
      let workspace = await storageDirectory(rootPath, createWorkspace, signal, handles)
      const account = requireUuid(accountId).toLowerCase()
      const scope = workspaceId === null ? '_default' : requireUuid(workspaceId).toLowerCase()
      for (const name of [account, scope]) {
        signal.throwIfAborted()
        const path = join(workspace.path, name)
        if (createWorkspace) await makeDirectory(path)
        if ((await lstat(path)).isSymbolicLink()) throw invalid('Account and workspace directories cannot be symlinks')
        workspace = await openDirectory(path, handles)
      }
      const prefixes = [resolve(rootPath, account, scope), process.platform === 'linux' ? await readlink(workspace.path) : await realpath(workspace.path)]

      const access = async (requested, options, use) => {
        const accessSignal = options.signal || signal
        const owned = new Set()
        const stack = [workspace]
        const trace = [identity(workspace.stat)]
        let pending = [...requested]
        let links = 0
        let steps = 0
        const ascend = async () => {
          if (stack.length === 1) throw outside()
          const { handle } = stack.pop()
          await handle?.close()
          owned.delete(handle)
        }
        const finish = async target => {
          const signature = JSON.stringify(trace)
          const revalidate = async check => {
            // Windows needs the old destination closed before it can be replaced.
            if (windows && owned.has(target.handle)) {
              await target.handle.close()
              owned.delete(target.handle)
            }
            return access(requested, { ...options, createParents: false }, async current => {
              if (current.signature !== signature) throw invalid('The file path changed during this operation. Read it again before retrying.', 'file_changed')
              if (check) return await check(current)
            })
          }
          accessSignal.throwIfAborted()
          return await use({ ...target, signature, revalidate })
        }
        try {
          if (windows) {
            const current = await openDirectory(workspace.path, owned)
            if (identity(current.stat) !== identity(workspace.stat)) throw invalid('The workspace directory changed during this operation', 'file_changed')
          }
          while (pending.length) {
            accessSignal.throwIfAborted()
            if (++steps > STEP_LIMIT || pending.join('/').length > PATH_LIMIT) throw loop()
            const name = pending.shift()
            if (!name || name === '.') continue
            if (name === '..') {
              await ascend()
              continue
            }
            if (isPrivateName(name)) throw invalid('Internal workspace paths are not accessible')
            const directory = stack.at(-1).path
            const path = join(directory, name)
            const last = pending.length === 0
            const stat = await inspect(path)
            // Check the requested leaf before expanding it, including dangling links.
            if (last && options.intent === 'create' && stat) throw invalid('The path already exists. Read the file before replacing or appending.')
            if (stat?.isSymbolicLink()) {
              if (windows) throw invalid('Workspace symlinks and junctions are not supported on Windows')
              if (options.intent === 'delete') throw invalid('Use the real file path to delete a file. Symlinks are not supported for deletion.')
              if (++links > LINK_LIMIT) throw loop()
              const target = await readlink(path)
              trace.push(['link', name, identity(stat), target])
              if (target.startsWith('/')) {
                const prefix = prefixes.find(value => target === value || target.startsWith(`${value}/`))
                if (!prefix) throw outside()
                while (stack.length > 1) await ascend()
                pending = [...target.slice(prefix.length).split('/'), ...pending]
              } else pending = [...target.split('/'), ...pending]
              continue
            }
            if (last && options.intent !== 'directory') {
              if (!stat && ['create', 'upsert'].includes(options.intent)) {
                trace.push(['missing', name, identity(stack.at(-1).stat)])
                return await finish({ directory, path, basename: name, handle: null, stat: null })
              }
              if (stat?.isDirectory()) {
                const target = await openDirectory(path, owned)
                trace.push(['target', name, identity(target.stat)])
                return await finish({ ...target, directory, basename: name })
              }
              if (stat) checkRegular(stat)
              const handle = await openRead(path)
              owned.add(handle)
              const actual = await handle.stat()
              checkRegular(actual)
              trace.push(['target', name, identity(actual)])
              return await finish({ directory, path, basename: name, handle, stat: actual })
            }
            if (!stat && options.createParents) await makeDirectory(path)
            const child = await openDirectory(path, owned)
            trace.push(['directory', name, identity(child.stat)])
            stack.push(child)
          }
          const target = stack.at(-1)
          return await finish({ ...target, directory: target.path, basename: null })
        } finally {
          for (const handle of [...owned].reverse()) await handle.close().catch(() => {})
        }
      }
      return await access(parts, { intent, createParents }, target => operation(target, access, () => prepareDeletion(workspace, parts, signal, handles)))
    } finally {
      for (const handle of [...handles].reverse()) await handle.close().catch(() => {})
    }
  }
  return within
}
