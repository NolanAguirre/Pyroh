import { getWorkspaceMcpLink } from './workspace-mcp-links.js'
import { resolveWorkspaceMcpEndpoint, withWorkspaceMcpClient } from './workspace-mcp-transport.js'

const CHAT_VPR_MCP_URL = process.env.CHAT_VPR_MCP_URL

const providers = new Map([
  ['vpr', { url: CHAT_VPR_MCP_URL || 'http://127.0.0.1:6100/chat-mcp', prefix: 'vpr_' }]
])

export const isWorkspaceMcpProvider = provider => providers.has(provider)

const maxImageBytes = 5 * 1024 * 1024
const maxTextBytes = 128 * 1024
const maxImages = 4
const maxTools = 64
const maxSchemaBytes = 128 * 1024
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')

const validImage = ({ mimeType, data }) => {
  if (mimeType !== 'image/png' && mimeType !== 'image/jpeg') return false
  if (!data || data.length > Math.ceil(maxImageBytes / 3) * 4) return false
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length > maxImageBytes || bytes.toString('base64') !== data) return false
  if (mimeType === 'image/jpeg') {
    return bytes.length > 4 && bytes.readUIntBE(0, 3) === 0xffd8ff && bytes.readUInt16BE(bytes.length - 2) === 0xffd9
  }
  return bytes.length >= 33 && bytes.subarray(0, 8).equals(pngSignature)
}

const unavailable = () => ({ text: 'This workspace tool is unavailable.', images: [] })

const readResult = result => {
  if (result.isError) return unavailable()
  const images = []
  const parts = []
  let size = 0
  for (const block of result.content) {
    if (block.type === 'text') {
      size += Buffer.byteLength(block.text) + 1
      if (size > maxTextBytes) return unavailable()
      parts.push(block.text)
    } else if (block.type === 'image') {
      if (images.length >= maxImages || !validImage(block)) return unavailable()
      images.push({ mimeType: block.mimeType, data: block.data })
    }
  }
  if (!images.length && !parts.length) return unavailable()
  return { text: parts.join('\n'), images }
}

const listTools = async (client, prefix, signal) => {
  const tools = new Map()
  const cursors = new Set()
  let cursor
  let size = 0
  do {
    signal.throwIfAborted()
    if (cursors.has(cursor) || cursors.size >= maxTools) throw new Error('Invalid workspace tool pagination')
    cursors.add(cursor)
    const page = await client.listTools(cursor ? { cursor } : {}, { signal })
    for (const { name, description, inputSchema, annotations } of page.tools) {
      if (!name.startsWith(prefix) || !/^[a-zA-Z0-9_-]{1,64}$/.test(name)) continue
      if (annotations?.readOnlyHint !== true || inputSchema.type !== 'object') continue
      const tool = { name, description: description || name, inputSchema }
      size += Buffer.byteLength(JSON.stringify(tool))
      if (size > maxSchemaBytes || tools.size >= maxTools || tools.has(name)) {
        throw new Error('Invalid workspace tool list')
      }
      tools.set(name, tool)
    }
    cursor = page.nextCursor
  } while (cursor)
  return [...tools.values()]
}

const deadlineSignal = (signal, timeout) => {
  const deadline = AbortSignal.timeout(timeout)
  return signal ? AbortSignal.any([signal, deadline]) : deadline
}

const discoverProvider = async (scope, config, signal) => {
  try {
    const link = await getWorkspaceMcpLink(scope)
    if (!link) return []
    const request = { ...scope, ...link, signal: deadlineSignal(signal, 3500) }
    const endpoint = await resolveWorkspaceMcpEndpoint({ ...request, url: config.url })
    const tools = await withWorkspaceMcpClient(
      { ...request, endpoint },
      (client, deadline) => listTools(client, config.prefix, deadline)
    )
    return tools.map(tool => ({ tool, scope, link, endpoint }))
  } catch {
    return []
  }
}

export const discoverWorkspaceMcp = async ({ accountId, workspaceId, signal }) => {
  const entries = new Map()
  if (accountId && workspaceId && !signal?.aborted) {
    const results = await Promise.all([...providers].map(([provider, config]) =>
      discoverProvider({ accountId, workspaceId, provider }, config, signal)
    ))
    for (const entry of results.flat()) entries.set(entry.tool.name, entry)
  }

  const call = async (name, args = {}) => {
    const entry = entries.get(name)
    if (!entry || signal?.aborted || !args || typeof args !== 'object' || Array.isArray(args)) return unavailable()
    const { scope, link, endpoint } = entry
    try {
      const current = await getWorkspaceMcpLink(scope)
      if (current?.linkId !== link.linkId || current.token !== link.token) return unavailable()
      const result = await withWorkspaceMcpClient(
        { ...scope, ...link, endpoint, signal: deadlineSignal(signal, 20000) },
        (client, deadline) => client.callTool({ name, arguments: args }, undefined, { signal: deadline })
      )
      const active = await getWorkspaceMcpLink(scope)
      if (active?.linkId !== link.linkId || active.token !== link.token) return unavailable()
      return readResult(result)
    } catch {
      return unavailable()
    }
  }

  return { tools: [...entries.values()].map(entry => entry.tool), call }
}
