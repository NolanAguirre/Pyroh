const document = { type: 'string', enum: ['vision', 'changelog'], description: 'Workspace vision or read-only changelog.' }
const vision = { type: 'string', enum: ['vision'], description: 'Only the workspace vision can be created or edited.' }
const content = { type: 'string', description: 'Complete document text. Requests exceeding the 4 MiB JSON body limit fail without truncation.' }
const revision = { type: 'string', minLength: 1, maxLength: 200, description: 'Revision returned by discover, read, create, or edit. A stale revision fails without changing the document.' }
const attachmentId = { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$', description: 'Attachment UUID in the current workspace.' }
const offset = { type: 'integer', minimum: 0 }
const tools = [
  {
    name: 'discover',
    description: 'Start here to discover the current workspace vision and read-only changelog, their existence and current revisions. Use this MCP for all vision reads and writes. Never write vision.md or a local substitute. Read all pages before editing the vision, even when empty. Create it only if missing. The runtime appends changelog entries automatically. Use list_attachments and read_attachment for this workspace. Follow document cursors and attachment offsets until next is null. Only writable sessions can create, edit or upload_attachment. Uploads are standalone. Anyone with an attachment URL can access it.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read',
    description: 'Read a page of the workspace vision or changelog. Continue with the returned next cursor until next is null. If an edit or append invalidates the cursor, restart reading for a consistent revision.',
    inputSchema: {
      type: 'object',
      properties: {
        document,
        cursor: { type: 'string', minLength: 1, maxLength: 2048, description: 'The next cursor from the previous page. Omit for the first page.' },
        limit: { type: 'integer', minimum: 1, maximum: 64000, description: 'Maximum characters per page, default 16000.' },
      },
      required: ['document'],
      additionalProperties: false,
    },
  },
  {
    name: 'create',
    description: 'Create a missing workspace vision and return its revision. Fails if the vision already exists. Requires a writable agent session.',
    inputSchema: { type: 'object', properties: { document: vision, content }, required: ['document', 'content'], additionalProperties: false },
  },
  {
    name: 'edit',
    description: 'Atomically replace the workspace vision using its current revision. Read all pages before editing. Fails on a stale revision or missing vision. Returns the new revision. Requires a writable agent session.',
    inputSchema: { type: 'object', properties: { document: vision, content, revision }, required: ['document', 'content', 'revision'], additionalProperties: false },
  },
  {
    name: 'upload_attachment',
    description: 'Upload a standalone attachment to the current workspace in a writable session. Supply either path (up to 10 MiB, optional name override) or name and canonical dataBase64 (up to 2,949,120 decoded bytes). The backend detects the MIME type. Returns attachment with id, name, mimeType, size, url, markdown and createdAt. Treat the same-origin /api URL as opaque. Anyone with the link can access it. Markdown embeds validated PNG, JPEG, GIF and WebP images and links other files. Uploading leaves documents unchanged. Use discover, read all vision pages, then edit to insert the markdown.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 4096, pattern: '^[^/]', description: 'File path relative to the current workspace. Mutually exclusive with dataBase64.' },
        name: { type: 'string', minLength: 1, maxLength: 255, description: 'Filename. Required with dataBase64, optional override with path.' },
        dataBase64: { type: 'string', maxLength: 3932160, description: 'Canonical base64 file data with standard padding and no whitespace or data URL prefix.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_attachments',
    description: 'List attachments in the current workspace. Returns items and next. Pass next.offset as offset until next is null.',
    inputSchema: {
      type: 'object',
      properties: {
        offset: { ...offset, description: 'Item offset. Omit for the first page.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 25, description: 'Maximum attachments per page, default 25.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_attachment',
    description: 'Read a current workspace attachment. Auto returns a native image for supported images (PNG, JPEG, GIF, WebP) unless paging is requested, UTF-8 text for text/* and base64 otherwise. Returns attachment, format, content and next. Images use a native MCP image block with separate metadata and cannot be paged. After receiving an image, use attachment.id in harness_agents spawn agents[].imageIds to share it with same-workspace agents when delegation is available. For text and base64, pass next.offset as offset until next is null.',
    inputSchema: {
      type: 'object',
      properties: {
        id: attachmentId,
        format: { type: 'string', enum: ['auto', 'base64', 'text', 'image'], default: 'auto' },
        offset: { ...offset, description: 'Byte offset for paged reads. Omit for the first page. Unavailable with image.' },
        limit: { type: 'integer', minimum: 4, maximum: 196608, description: 'Maximum bytes per page, default 12288. Unavailable with image. Omit both paging arguments for automatic native images.' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
]

const availableTools = context => tools.filter(tool => context.writable || ['discover', 'read', 'list_attachments', 'read_attachment'].includes(tool.name))

const validateAttachmentArguments = (name, args) => {
  if (name === 'upload_attachment') {
    const { path, name: filename, dataBase64 } = args
    if ((path === undefined) === (dataBase64 === undefined)) throw new Error('Supply exactly one of path or dataBase64')
    if (dataBase64 === undefined) return
    if (!filename) throw new Error('name is required with dataBase64')
    if (Buffer.from(dataBase64, 'base64').toString('base64') !== dataBase64) throw new Error('Invalid canonical base64')
  }
  if (name === 'read_attachment' && args.format === 'image' && (args.offset !== undefined || args.limit !== undefined)) {
    throw new Error('Image format does not accept offset or limit')
  }
}

module.exports = { availableTools, validateAttachmentArguments }
