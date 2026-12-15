const fs = require('fs')
const path = require('path')
const { randomUUID } = require('crypto')
const paths = require('./paths')
const fileLock = require('./fileLock')

const createVisionStore = () => {
  const documents = ['vision', 'current-status']
  const revisionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  const error = (status, message) => Object.assign(new Error(message), { status })
  const validRevision = (revision) => typeof revision === 'string' && revision.length === 36 && revisionPattern.test(revision)
  const descriptorPath = (fd) => `/proc/${process.pid}/fd/${fd}`

  const validateArgs = (args, allowed) => {
    if (!args || typeof args !== 'object' || Array.isArray(args) || ![Object.prototype, null].includes(Object.getPrototypeOf(args))) {
      throw error(400, 'Arguments must be an object')
    }
    if (Reflect.ownKeys(args).some((key) => !allowed.includes(key))) throw error(400, 'Unknown argument')
    if (Object.values(Object.getOwnPropertyDescriptors(args)).some((descriptor) => !Object.hasOwn(descriptor, 'value'))) {
      throw error(400, 'Arguments must contain plain values')
    }
    if (!Object.hasOwn(args, 'document') || !documents.includes(args.document)) {
      throw error(400, 'document must be vision or current-status')
    }
  }

  const validateContent = (args) => {
    if (!Object.hasOwn(args, 'content') || typeof args.content !== 'string') throw error(400, 'content must be a string')
  }

  const openDirectory = (file, create, parent) => {
    if (create) {
      try { fs.mkdirSync(file, { mode: 0o700 }) }
      catch (err) { if (err.code !== 'EEXIST') throw err }
      fs.fsyncSync(parent)
    }
    try {
      return fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW)
    } catch (err) {
      if (err.code === 'ENOENT' && !create) return null
      throw err
    }
  }

  const withWorkspace = (workspaceId, create, action, writeDir) => {
    const workspace = paths.visionWorkspaceDir(workspaceId, writeDir)
    const root = path.dirname(path.dirname(workspace))
    const descriptors = []
    let lock
    try {
      // The configured root is trusted. Every child lookup stays anchored to an
      // open directory, so replacing a path with a symlink cannot redirect I/O.
      if (create) {
        const firstCreated = fs.mkdirSync(root, { recursive: true, mode: 0o700 })
        if (firstCreated) {
          const lastParent = path.dirname(path.resolve(firstCreated))
          let directory = path.resolve(root)
          for (;;) {
            const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW)
            try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
            if (directory === lastParent) break
            directory = path.dirname(directory)
          }
        }
      }
      const rootFd = openDirectory(root, false)
      if (rootFd === null) return action(null)
      descriptors.push(rootFd)
      const visionFd = openDirectory(path.join(descriptorPath(rootFd), 'vision'), create, rootFd)
      if (visionFd === null) return action(null)
      descriptors.push(visionFd)
      const workspaceFd = openDirectory(path.join(descriptorPath(visionFd), workspaceId), create, visionFd)
      if (workspaceFd === null) return action(null)
      descriptors.push(workspaceFd)
      const directory = descriptorPath(workspaceFd)
      const lockFd = fs.openSync(path.join(directory, '.lock'), fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o600)
      descriptors.push(lockFd)
      const stat = fs.fstatSync(lockFd)
      if (!stat.isFile() || stat.nlink !== 1) throw error(400, 'Unsafe Vision lock file')
      // fileLock's helper opens this pinned inode instead of a caller-controlled path.
      lock = fileLock.acquire(descriptorPath(lockFd))
      return action({ directory, fd: workspaceFd })
    } catch (err) {
      if (err.status) throw err
      if (['ELOOP', 'ENOTDIR', 'ENAMETOOLONG'].includes(err.code)) throw error(400, 'Unsafe Vision storage path')
      throw Object.assign(error(409, 'Vision storage is unavailable'), { cause: err })
    } finally {
      try {
        if (lock) {
          try { lock.release() }
          catch (err) { throw Object.assign(error(409, 'Could not release Vision storage lock'), { cause: err }) }
        }
      } finally {
        for (const fd of descriptors.reverse()) fs.closeSync(fd)
      }
    }
  }

  const load = (storage, document) => {
    if (!storage) return null
    let fd
    try {
      fd = fs.openSync(path.join(storage.directory, `${document}.json`), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    } catch (err) {
      if (err.code === 'ENOENT') return null
      throw err
    }
    try {
      const stat = fs.fstatSync(fd)
      // A crash between exclusive publication and temp cleanup can leave a
      // second hard link to this complete record. It remains safe to read.
      if (!stat.isFile()) throw error(400, 'Unsafe Vision document file')
      const record = JSON.parse(fs.readFileSync(fd, 'utf8'))
      if (!record || typeof record.content !== 'string' || !validRevision(record.revision)) {
        throw error(409, 'Invalid stored Vision document')
      }
      return record
    } finally {
      fs.closeSync(fd)
    }
  }

  const save = (storage, document, content, exclusive) => {
    const record = { revision: randomUUID(), content }
    const target = path.join(storage.directory, `${document}.json`)
    const temporary = path.join(storage.directory, `.${document}.${randomUUID()}.tmp`)
    const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600)
    try {
      try {
        fs.writeFileSync(fd, `${JSON.stringify(record)}\n`, 'utf8')
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      if (exclusive) {
        // Linking a complete, synced file publishes it without overwriting an
        // existing name. Rename provides atomic replacement for edits.
        try { fs.linkSync(temporary, target) }
        catch (err) {
          if (err.code === 'EEXIST') throw Object.assign(error(409, 'Document already exists'), { code: 'EEXIST' })
          throw err
        }
      } else {
        fs.renameSync(temporary, target)
      }
    } finally {
      try { fs.unlinkSync(temporary) }
      catch (err) { if (err.code !== 'ENOENT') throw err }
      fs.fsyncSync(storage.fd)
    }
    return { document, revision: record.revision }
  }

  const initialize = (workspaceId, writeDir) => withWorkspace(workspaceId, true, (storage) => {
    const counts = { created: 0, existing: 0 }
    for (const document of documents) {
      // Preserve every existing entry, including corrupt files and dangling
      // symlinks. Initialization never reads or replaces document contents.
      if (fs.lstatSync(path.join(storage.directory, `${document}.json`), { throwIfNoEntry: false })) {
        counts.existing += 1
        continue
      }
      try {
        save(storage, document, '', true)
        counts.created += 1
      } catch (err) {
        // Exclusive publication also protects against writers outside our lock.
        if (err.code !== 'EEXIST') throw err
        counts.existing += 1
      }
    }
    return counts
  }, writeDir)

  const decodeCursor = (cursor, workspaceId, document) => {
    if (typeof cursor !== 'string' || !cursor || cursor.length > 2048 || /[^A-Za-z0-9_-]/.test(cursor)) {
      throw error(400, 'Invalid cursor')
    }
    let value
    try {
      const bytes = Buffer.from(cursor, 'base64url')
      if (bytes.toString('base64url') !== cursor) throw error(400, 'Invalid cursor')
      value = JSON.parse(bytes.toString('utf8'))
    } catch {
      throw error(400, 'Invalid cursor')
    }
    if (!value || Object.keys(value).length !== 4 || value.workspaceId !== workspaceId || value.document !== document || !validRevision(value.revision) || !Number.isSafeInteger(value.offset) || value.offset < 0) {
      throw error(400, 'Cursor does not match this workspace and document')
    }
    return value
  }

  const discover = (workspaceId) => withWorkspace(workspaceId, false, (storage) => ({
    documents: documents.map((document) => {
      const record = load(storage, document)
      return { document, exists: record !== null, revision: record?.revision ?? null }
    }),
  }))

  const read = (workspaceId, args) => {
    validateArgs(args, ['document', 'cursor', 'limit'])
    const limit = Object.hasOwn(args, 'limit') ? args.limit : 16000
    if (!Number.isInteger(limit) || limit < 1 || limit > 64000) throw error(400, 'limit must be an integer from 1 to 64000')
    const cursor = Object.hasOwn(args, 'cursor') ? decodeCursor(args.cursor, workspaceId, args.document) : null
    return withWorkspace(workspaceId, false, (storage) => {
      const record = load(storage, args.document)
      if (!record) throw error(404, 'Document does not exist')
      if (cursor && cursor.revision !== record.revision) throw error(409, 'Cursor revision is stale')
      const offset = cursor?.offset ?? 0
      const { content, revision } = record
      const previous = content.charCodeAt(offset - 1)
      const current = content.charCodeAt(offset)
      if (offset > content.length || (previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff)) {
        throw error(400, 'Invalid cursor offset')
      }
      // Limits count Unicode code points. Cursor offsets use UTF-16 positions,
      // always at a code point boundary, preserving paired surrogates.
      let end = offset
      let count = 0
      while (end < content.length && count < limit) {
        end += content.codePointAt(end) > 0xffff ? 2 : 1
        count += 1
      }
      const next = end < content.length
        ? Buffer.from(JSON.stringify({ workspaceId, document: args.document, revision, offset: end }), 'utf8').toString('base64url')
        : null
      return { document: args.document, content: content.slice(offset, end), revision, next }
    })
  }

  const create = (workspaceId, args) => {
    validateArgs(args, ['document', 'content'])
    validateContent(args)
    return withWorkspace(workspaceId, true, (storage) => {
      if (load(storage, args.document)) throw error(409, 'Document already exists')
      return save(storage, args.document, args.content, true)
    })
  }

  const edit = (workspaceId, args) => {
    validateArgs(args, ['document', 'content', 'revision'])
    validateContent(args)
    if (!Object.hasOwn(args, 'revision') || typeof args.revision !== 'string' || !args.revision) throw error(400, 'A nonempty revision string is required')
    return withWorkspace(workspaceId, false, (storage) => {
      const record = load(storage, args.document)
      if (!record) throw error(404, 'Document does not exist')
      if (args.revision !== record.revision) throw error(409, 'Revision conflict')
      return save(storage, args.document, args.content, false)
    })
  }

  return { discover, read, create, edit, initialize }
}

module.exports = createVisionStore()
