const fs = require('node:fs')
const path = require('node:path')
const { isUtf8 } = require('node:buffer')
const { randomUUID } = require('node:crypto')
const { validateBytes, MAX_IMAGE_BYTES } = require('./imageStore')
const { openRegularSync, validStorageName, assertNamedFile } = require('./storageFs')

const maxBase64Length = 3932160
const maxHeader = 1024
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const validName = name => typeof name === 'string' && name.trim() && name !== '.' && name !== '..'
  && !/[\x00-\x1f\x7f/\\\p{Cs}]/u.test(name) && Buffer.byteLength(name) <= 255
const filename = id => `attachment-${id}.bin`

const detectType = bytes => {
  const signature = bytes.toString('hex', 0, 4)
  const image = { '89504e47': 'image/png', '47494638': 'image/gif', '52494646': 'image/webp' }[signature]
    || (signature.startsWith('ffd8') ? 'image/jpeg' : null)
  if (image) {
    try {
      validateBytes(bytes, image)
      return image
    } catch (err) {
      if (err.status !== 400) throw err
      return 'application/octet-stream'
    }
  }
  if (bytes.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf'
  return !bytes.includes(0) && isUtf8(bytes) ? 'text/plain' : 'application/octet-stream'
}

const describe = (workspaceId, record) => {
  const { id, name, mimeType, size, createdAt } = record
  const url = `/api/workspaces/${workspaceId}/vision/attachments/${id}`
  const label = name.replace(/[\\[\]*_`~<>&|]/g, '\\$&')
  const markdown = `${imageTypes.has(mimeType) ? '!' : ''}[${label}](${url})`
  return { id, name, mimeType, size, createdAt, url, markdown }
}

const createVisionAttachments = ({ withWorkspace, openDirectory, publish, validateFields, validId, error }) => {
  const readRange = (fd, position, size) => {
    const bytes = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      const count = fs.readSync(fd, bytes, offset, size - offset, position + offset)
      if (!count) throw error(409, 'File changed while reading')
      offset += count
    }
    return bytes
  }

  const importFile = (cwd, source) => {
    if (typeof source !== 'string' || source.length > 4096 || !cwd || !path.isAbsolute(cwd)
      || /[\x00-\x1f\\:]/.test(source)) throw error(400, 'Expected a workspace-relative file path')
    const parts = source.replace(/^\.\//, '').split('/')
    if (parts.some(part => !part || part === '.' || part === '..' || !validStorageName(part))) {
      throw error(400, 'Expected a workspace-relative file path without traversal')
    }
    const basename = parts.pop()
    const descriptors = []
    try {
      let parent = openDirectory(fs.realpathSync.native(cwd), descriptors)
      for (const part of parts) {
        if (!parent) break
        parent = openDirectory(path.join(parent.directory(), part), descriptors, false, parent)
      }
      if (!parent) throw error(404, 'Workspace file does not exist')
      const file = path.join(parent.directory(), basename)
      const fd = openRegularSync(file)
      descriptors.push(fd)
      const stat = assertNamedFile(file, fd)
      if (stat.nlink !== 1n) throw error(400, 'Hard links cannot be imported')
      if (stat.size > BigInt(MAX_IMAGE_BYTES)) throw error(413, 'Attachment exceeds 10 MiB')
      const bytes = readRange(fd, 0, Number(stat.size))
      const after = assertNamedFile(path.join(parent.directory(), basename), fd)
      if (stat.size !== after.size || stat.ctimeNs !== after.ctimeNs) throw error(409, 'Workspace file changed while reading')
      return bytes
    } catch (err) {
      if (err.status) throw err
      if (err.code === 'ENOENT') throw error(404, 'Workspace file does not exist')
      throw error(400, 'Cannot import workspace file. Use a readable regular file without symlinks')
    } finally {
      for (const fd of descriptors.reverse()) fs.closeSync(fd)
    }
  }

  const decode = data => {
    if (typeof data !== 'string' || !data.length) throw error(400, 'Expected nonempty base64 data')
    if (data.length > maxBase64Length) throw error(413, 'Base64 upload exceeds 2949120 bytes')
    const bytes = Buffer.from(data, 'base64')
    if (bytes.toString('base64') !== data) throw error(400, 'Invalid base64 data')
    return bytes
  }

  const uploadAttachment = (workspaceId, args, cwd) => {
    validateFields(args, ['path', 'name', 'dataBase64'])
    const fromPath = Object.hasOwn(args, 'path')
    if (fromPath === Object.hasOwn(args, 'dataBase64')) throw error(400, 'Provide either path or dataBase64')
    const name = Object.hasOwn(args, 'name') ? args.name : typeof args.path === 'string' && path.posix.basename(args.path)
    if (!validName(name)) throw error(400, 'Expected a filename of at most 255 UTF-8 bytes')
    const bytes = fromPath ? importFile(cwd, args.path) : decode(args.dataBase64)
    if (!bytes.length) throw error(400, 'Cannot upload an empty file')
    const record = { id: randomUUID(), name, mimeType: detectType(bytes), size: bytes.length, createdAt: Date.now() }
    // Publish the metadata line and raw payload together, independent of document revisions.
    return withWorkspace(workspaceId, true, storage => {
      publish(storage, filename(record.id), [`${JSON.stringify(record)}\n`, bytes], true)
      return { attachment: describe(workspaceId, record) }
    })
  }

  const openAttachment = (storage, workspaceId, id, action) => {
    if (!validId(id)) throw error(400, 'Invalid attachment id')
    if (!storage) throw error(404, 'Attachment not found')
    let fd
    try {
      fd = openRegularSync(path.join(storage.directory(), filename(id)))
      const stat = fs.fstatSync(fd)
      if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES + maxHeader) throw error(409, 'Invalid attachment file')
      const header = readRange(fd, 0, Math.min(stat.size, maxHeader))
      const end = header.indexOf(10)
      if (end < 0) throw error(409, 'Invalid attachment header')
      const record = JSON.parse(header.toString('utf8', 0, end))
      if (record?.id !== id || !validName(record.name) || !Number.isSafeInteger(record.createdAt)
        || !Number.isInteger(record.size) || record.size < 1 || record.size > MAX_IMAGE_BYTES
        || record.size !== stat.size - end - 1 || typeof record.mimeType !== 'string') {
        throw error(409, 'Invalid attachment metadata')
      }
      const read = (offset = 0, length = record.size) => readRange(fd, end + 1 + offset, length)
      return action(describe(workspaceId, record), read)
    } catch (err) {
      if (err.code === 'ENOENT') throw error(404, 'Attachment not found')
      throw err
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }

  const listAttachments = (workspaceId, args) => {
    validateFields(args, ['offset', 'limit'])
    const { offset = 0, limit = 25 } = args
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw error(400, 'Expected a nonnegative offset and a limit from 1 to 100')
    }
    return withWorkspace(workspaceId, false, storage => {
      const ids = storage ? fs.readdirSync(storage.directory())
        .filter(file => file.startsWith('attachment-') && file.endsWith('.bin'))
        .map(file => file.slice('attachment-'.length, -4)).filter(validId).sort() : []
      const items = ids.slice(offset, offset + limit).map(id => openAttachment(storage, workspaceId, id, item => item))
      return { items, next: offset + limit < ids.length ? { offset: offset + limit } : null }
    })
  }

  const readAttachment = (workspaceId, args) => {
    validateFields(args, ['id', 'format', 'offset', 'limit'])
    const { id, format = 'auto', offset = 0, limit = 12288 } = args
    const paged = Object.hasOwn(args, 'offset') || Object.hasOwn(args, 'limit')
    if (!['auto', 'image', 'base64', 'text'].includes(format)) throw error(400, 'Unknown attachment format')
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 4 || limit > 196608) {
      throw error(400, 'Expected a nonnegative byte offset and a byte limit from 4 to 196608')
    }
    return withWorkspace(workspaceId, false, storage => openAttachment(storage, workspaceId, id, (attachment, read) => {
      const { size, mimeType } = attachment
      const image = imageTypes.has(mimeType)
      if (format === 'image' || (format === 'auto' && image && !paged)) {
        if (!image || paged) throw error(400, 'Image format requires an unpaged, supported image')
        const bytes = read()
        validateBytes(bytes, mimeType)
        return { attachment, format: 'image', content: bytes.toString('base64'), next: null }
      }
      if (offset > size) throw error(400, 'Byte offset exceeds file size')
      const text = format === 'text' || (format === 'auto' && mimeType.startsWith('text/'))
      const bytes = read(offset, Math.min(size - offset, limit + (text ? 1 : 0)))
      let length = Math.min(limit, bytes.length)
      if (text) {
        // Leave a partial code point for the next page.
        while (length > 0 && length < bytes.length && (bytes[length] & 0xc0) === 0x80) length -= 1
        if ((!length && bytes.length) || !isUtf8(bytes.subarray(0, length))) throw error(400, 'Invalid UTF-8 data or offset')
      }
      const next = offset + length < size ? { offset: offset + length } : null
      const content = bytes.toString(text ? 'utf8' : 'base64', 0, length)
      return { attachment, format: text ? 'text' : 'base64', content, next }
    }))
  }

  const downloadAttachment = (workspaceId, id) => withWorkspace(workspaceId, false, storage =>
    openAttachment(storage, workspaceId, id, (attachment, read) => {
      const bytes = read()
      const inline = imageTypes.has(attachment.mimeType)
      if (inline) validateBytes(bytes, attachment.mimeType)
      return { attachment, bytes, inline }
    }))

  return { uploadAttachment, listAttachments, readAttachment, downloadAttachment }
}

module.exports = createVisionAttachments
