const document = { type: 'string', enum: ['vision', 'current-status'], description: 'Document in the authenticated session workspace.' }
const content = { type: 'string', description: 'Complete document text. Requests exceeding the 4 MiB JSON body limit fail without truncation.' }
const revision = { type: 'string', minLength: 1, maxLength: 200, description: 'Revision returned by discover, read, create, or edit. A stale revision fails without changing the document.' }
const tools = [
  {
    name: 'discover',
    description: 'Start here for the workspace vision and current-status. Use this MCP for all vision reads and writes. Never write vision.md or a local substitute. Discover returns existence and current revisions for the authenticated session workspace. Edit existing documents even when empty. Create only missing documents.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read',
    description: 'Read a bounded page of the vision or current-status document. Continue with the returned next cursor until next is null to read the complete document. A concurrent edit invalidates the cursor: restart reading to obtain a consistent revision. No document text is silently truncated.',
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
    description: 'Explicitly create a missing vision or current-status document in this session workspace. Fails if the document already exists. Returns its revision. Requires a writable agent session.',
    inputSchema: { type: 'object', properties: { document, content }, required: ['document', 'content'], additionalProperties: false },
  },
  {
    name: 'edit',
    description: 'Atomically replace a vision or current-status document using its current revision. Fails on a stale revision or missing document. Read all pages before editing long documents. Returns the new revision. Requires a writable agent session.',
    inputSchema: { type: 'object', properties: { document, content, revision }, required: ['document', 'content', 'revision'], additionalProperties: false },
  },
]

const availableTools = context => tools.filter(tool => context.writable || ['discover', 'read'].includes(tool.name))

module.exports = { availableTools }
