const document = { type: 'string', enum: ['vision', 'changelog'], description: 'Workspace vision or read-only changelog.' }
const vision = { type: 'string', enum: ['vision'], description: 'Only the workspace vision can be created or edited.' }
const content = { type: 'string', description: 'Complete document text. Requests exceeding the 4 MiB JSON body limit fail without truncation.' }
const revision = { type: 'string', minLength: 1, maxLength: 200, description: 'Revision returned by discover, read, create, or edit. A stale revision fails without changing the document.' }
const tools = [
  {
    name: 'discover',
    description: 'Start here to discover the workspace vision and read-only changelog, their existence and current revisions. Use this MCP for all vision reads and writes. Never write vision.md or a local substitute. Edit the existing vision even when empty. Create it only if missing. The runtime appends changelog entries automatically.',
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
]

const availableTools = context => tools.filter(tool => context.writable || ['discover', 'read'].includes(tool.name))

module.exports = { availableTools }
