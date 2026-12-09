import { constants } from 'node:fs'
import { open, mkdir, lstat, readlink } from 'node:fs/promises'
import { resolve, parse } from 'node:path'
import { failure, requireUuid } from './errors.js'

const TEMP_PREFIX = '.chatgpt-'
const LINK_LIMIT = 40
const STEP_LIMIT = 1024
const PATH_LIMIT = 16384
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
const fileFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const invalid = message => failure(400, message, 'file_error')
const loop = () => Object.assign(new Error('Too many symbolic links'), { code: 'ELOOP' })
const outside = () => invalid('The symlink target is outside this workspace')
const identity = stat => `${stat.dev}:${stat.ino}`
const descriptor = handle => `/proc/self/fd/${handle.fd}`
const makeDirectory = async path => mkdir(path, { mode: 0o700 }).catch(error => {
  if (error.code !== 'EEXIST') throw error
})
const inspect = async path => lstat(path).catch(error => {
  if (error.code !== 'ENOENT') throw error
  return null
})

// Only the configured storage prefix may traverse outside the eventual workspace.
// Every real directory is opened without following links and retained by descriptor.
const storageDirectory = async (root, create, signal, handles) => {
  const anchor = await open(parse(root).root, directoryFlags)
  handles.add(anchor)
  const stack = [anchor]
  let pending = root.slice(parse(root).root.length).split('/').filter(Boolean)
  let links = 0
  let steps = 0
  const ascend = async () => {
    if (stack.length === 1) return
    const handle = stack.pop()
    await handle.close()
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
    const path = `${descriptor(stack.at(-1))}/${name}`
    const stat = await inspect(path)
    if (stat?.isSymbolicLink()) {
      if (++links > LINK_LIMIT) throw loop()
      const target = await readlink(path)
      if (target.startsWith('/')) while (stack.length > 1) await ascend()
      pending = [...target.split('/'), ...pending]
      continue
    }
    if (!stat && create) await makeDirectory(path)
    const handle = await open(path, directoryFlags)
    handles.add(handle)
    stack.push(handle)
  }
  return stack.at(-1)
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
        const path = `${descriptor(workspace)}/${name}`
        if (createWorkspace) await makeDirectory(path)
        if ((await lstat(path)).isSymbolicLink()) throw invalid('Account and workspace directories cannot be symlinks')
        workspace = await open(path, directoryFlags)
        handles.add(workspace)
      }
      const workspaceStat = await workspace.stat()
      const prefixes = [resolve(rootPath, account, scope), await readlink(descriptor(workspace))]

      const access = async (requested, options, use) => {
        const accessSignal = options.signal || signal
        const owned = new Set()
        const stack = [{ handle: workspace, stat: workspaceStat }]
        const trace = [identity(workspaceStat)]
        let pending = [...requested]
        let links = 0
        let steps = 0
        const ascend = async () => {
          if (stack.length === 1) throw outside()
          const { handle } = stack.pop()
          await handle.close()
          owned.delete(handle)
        }
        const finish = async target => {
          const signature = JSON.stringify(trace)
          const revalidate = async check => access(requested, { ...options, createParents: false }, async current => {
            if (current.signature !== signature) throw invalid('The file path changed during this operation. Read it again before retrying.')
            if (check) return await check(current)
          })
          accessSignal.throwIfAborted()
          return await use({ ...target, signature, revalidate })
        }
        try {
          while (pending.length) {
            accessSignal.throwIfAborted()
            if (++steps > STEP_LIMIT || pending.join('/').length > PATH_LIMIT) throw loop()
            const name = pending.shift()
            if (!name || name === '.') continue
            if (name === '..') {
              await ascend()
              continue
            }
            if (name.startsWith(TEMP_PREFIX)) throw invalid('Symlinks to internal temporary files are not supported')
            const directory = descriptor(stack.at(-1).handle)
            const path = `${directory}/${name}`
            const last = pending.length === 0
            const stat = await inspect(path)
            // Check the requested leaf before expanding it, including dangling links.
            if (last && options.intent === 'create' && stat) throw invalid('The path already exists. Read the file before replacing or appending.')
            if (stat?.isSymbolicLink()) {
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
              if (stat && !stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)) throw invalid('Only regular files without hard links are supported')
              const handle = await open(path, fileFlags)
              owned.add(handle)
              const actual = await handle.stat()
              if (!actual.isDirectory() && (!actual.isFile() || actual.nlink !== 1)) throw invalid('Only regular files without hard links are supported')
              trace.push(['target', name, identity(actual)])
              return await finish({ directory, path: actual.isDirectory() ? descriptor(handle) : path, basename: name, handle, stat: actual })
            }
            if (!stat && options.createParents) await makeDirectory(path)
            const handle = await open(path, directoryFlags)
            owned.add(handle)
            const actual = await handle.stat()
            trace.push(['directory', name, identity(actual)])
            stack.push({ handle, stat: actual })
          }
          const { handle, stat } = stack.at(-1)
          return await finish({ directory: descriptor(handle), path: descriptor(handle), basename: null, handle, stat })
        } finally {
          for (const handle of [...owned].reverse()) await handle.close().catch(() => {})
        }
      }
      return await access(parts, { intent, createParents }, target => operation(target, access))
    } finally {
      for (const handle of [...handles].reverse()) await handle.close().catch(() => {})
    }
  }
  return within
}
