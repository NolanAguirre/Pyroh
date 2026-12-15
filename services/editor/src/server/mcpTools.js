const fs = require('node:fs/promises')
const Ajv = require('ajv')
const mime = require('mime-types')
const fileSystem = require('../store/fileSystem')
const { messageFiles } = require('../store/messageFiles')
const { errorResponse } = require('./sendError')
const { MAX_FILE_BYTES, MAX_FILES } = require('./uploadLimits')

const MAX_RAW_BYTES = 4 * 1024 * 1024
const ajv = new Ajv({ ownProperties: true })
const workspace = { type: 'string', minLength: 1, description: 'Workspace ID. Omit to use the default base or a named root.' }
const scope = {
  workspace,
  root: { type: 'string', minLength: 1, description: 'Configured root name. Omit workspace when using root.' },
}
const path = { type: 'string', minLength: 1, description: 'Path relative to the selected directory.' }
const directory = { type: 'string', description: 'Relative directory path. Omit for the top level.' }
const file = { ...scope, path }
const objectSchema = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false })
const upload = objectSchema({
  name: { type: 'string', minLength: 1, description: 'File name, without directories.' },
  base64: { type: 'string', description: 'Standard padded base64 file bytes without a data URL prefix.' },
}, ['name', 'base64'])

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const create = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
const change = { readOnlyHint: false, destructiveHint: true, openWorldHint: false }

const uploadFiles = ({ files, ...target }) => {
  const decoded = files.map(({ name, base64 }) => {
    const buffer = Buffer.from(base64, 'base64')
    if (buffer.length > MAX_FILE_BYTES) throw Object.assign(new Error('File too large'), { httpStatus: 413 })
    if (buffer.toString('base64') !== base64) throw Object.assign(new Error('Invalid base64 data'), { httpStatus: 400 })
    return { originalname: name, buffer }
  })
  return fileSystem.uploadFiles({ ...target, files: decoded })
}

const readRaw = async ({ offset = 0, limit = MAX_RAW_BYTES, ...target }) => {
  const media = await fileSystem.mediaPath(target)
  const handle = await fs.open(media, 'r')
  try {
    const { size } = await handle.stat()
    if (offset > size) throw Object.assign(new Error('Offset exceeds file size'), { httpStatus: 416 })
    const buffer = Buffer.alloc(Math.min(limit, size - offset))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
    return {
      path: target.path,
      mimeType: mime.lookup(target.path) || 'application/octet-stream',
      size,
      offset,
      nextOffset: bytesRead && offset + bytesRead < size ? offset + bytesRead : null,
      base64: buffer.toString('base64', 0, bytesRead),
    }
  } finally {
    await handle.close()
  }
}

const tool = (name, description, annotations, properties, required, run) => {
  const inputSchema = objectSchema(properties, required)
  return { definition: { name, description, annotations, inputSchema }, validate: ajv.compile(inputSchema), run }
}

const operations = [
  tool('list_directory', 'List files and directories with size, modification time and symlink information.',
    read, { ...scope, path: directory }, [], fileSystem.listDir),
  tool('search_files', 'Find literal text across files with smart case matching. Returns up to 200 matches with line numbers and a truncation flag.',
    read, { ...scope, q: { type: 'string', maxLength: 500 } }, ['q'],
    ({ q, ...target }) => fileSystem.search({ ...target, query: q })),
  tool('message_files', 'Find existing workspace file paths mentioned in message text. Accepts a workspace ID only for scope.',
    read, { workspace, text: { type: 'string', maxLength: 1024 * 1024 } }, ['text'], messageFiles),
  tool('read_file', 'Read UTF-8 text up to 5 MiB and get mtime for safe edits. Binary content is null. Use read_raw for media.',
    read, file, ['path'], fileSystem.readFile),
  tool('read_raw', 'Read image, audio or video bytes as base64. Follow nextOffset until null, decoding each chunk separately. Complete images and audio also return native MCP content.',
    read, {
      ...file,
      offset: { type: 'integer', minimum: 0, description: 'Starting byte, defaults to zero.' },
      limit: { type: 'integer', minimum: 1, maximum: MAX_RAW_BYTES, description: 'Byte count, defaults to 4 MiB.' },
    }, ['path'], readRaw),
  tool('create_file', 'Create an empty file. Fails if the path already exists.',
    create, file, ['path'], fileSystem.createFile),
  tool('create_directory', 'Create a directory in an existing parent. Fails if the path already exists.',
    create, file, ['path'], fileSystem.createDir),
  tool('write_file', 'Create or replace a UTF-8 file with the complete content. Pass mtime from read_file to avoid overwriting concurrent edits.',
    change, {
      ...file,
      content: { type: 'string' },
      mtime: { type: 'number', description: 'Expected modification time in milliseconds.' },
    }, ['path', 'content'], fileSystem.writeFile),
  tool('rename', 'Move or rename a file or directory within the same root. The destination must not exist.',
    change, { ...scope, from: path, to: path }, ['from', 'to'], fileSystem.rename),
  tool('delete', 'Delete a file, symlink or directory. Deleting a directory permanently removes its contents recursively.',
    change, file, ['path'], async args => {
      await fileSystem.remove(args)
      return { deleted: args.path }
    }),
  tool('upload_files', 'Upload up to 50 files to an existing directory, overwriting same-named files. Each file may be up to 16 MiB. Split batches that exceed 24 MiB of encoded JSON.',
    change, {
      ...scope,
      path: directory,
      files: { type: 'array', minItems: 1, maxItems: MAX_FILES, items: upload },
    }, ['files'], uploadFiles),
]

const tools = operations.map(({ definition }) => definition)

const result = (data, isError = false) => {
  const content = [{ type: 'text', text: JSON.stringify(data) }]
  if (data.offset === 0 && data.nextOffset === null && data.base64) {
    const type = data.mimeType.split('/')[0]
    if (type === 'image' || type === 'audio') {
      const { base64, ...metadata } = data
      content[0].text = JSON.stringify(metadata)
      content.push({ type, data: base64, mimeType: data.mimeType })
    }
  }
  return { content, structuredContent: data, isError }
}

const callTool = async (name, args) => {
  const operation = operations.find(({ definition }) => definition.name === name)
  if (!operation) return result({ error: 'Unknown tool' }, true)
  if (!operation.validate(args)) {
    return result({ status: 400, error: ajv.errorsText(operation.validate.errors, { dataVar: 'arguments' }) }, true)
  }
  try {
    const { root, ...input } = args
    return result(await operation.run({ ...input, rootName: root }))
  } catch (err) {
    const { status, body } = errorResponse(err)
    return result({ status, ...body }, true)
  }
}

module.exports = { tools, callTool }
