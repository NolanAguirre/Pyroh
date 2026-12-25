import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { requireUuid } from './errors.js'

const maxResponseBytes = 8 * 1024 * 1024
const maxScopeBytes = 1024

const readResponse = async (response, token, limit) => {
  if (!response.ok || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    await response.body?.cancel()
    throw new Error('Workspace provider unavailable')
  }
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new Error('Workspace provider response too large')
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw new Error('Workspace provider response too large')
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks).toString('utf8')
  const value = JSON.parse(body)
  if (body.includes(token) || JSON.stringify(value).includes(token)) {
    throw new Error('Invalid workspace provider response')
  }
  return { body, value }
}

// Only the server's endpoint, link and protocol headers may cross this boundary.
const postProvider = (endpoint, { accountId, workspaceId, linkId, token }, { accept, body, signal, version }) => {
  const headers = new Headers({
    accept,
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
    'x-chat-account-id': accountId,
    'x-chat-workspace-id': workspaceId,
    'x-chat-link-id': linkId
  })
  if (version) headers.set('mcp-protocol-version', version)
  return fetch(endpoint, {
    method: 'POST',
    headers,
    body,
    signal,
    credentials: 'omit',
    redirect: 'error'
  })
}

export const resolveWorkspaceMcpEndpoint = async ({ url, signal, ...link }) => {
  const base = new URL(url)
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.hash) {
    throw new Error('Invalid workspace provider URL')
  }
  signal.throwIfAborted()
  const response = await postProvider(new URL('/chat-mcp/scope', base), link, {
    accept: 'application/json',
    body: '{}',
    signal
  })
  const { value } = await readResponse(response, link.token, maxScopeBytes)
  const storyId = requireUuid(value?.storyId)
  return new URL(`/mcp/${storyId}`, base)
}

const providerFetch = ({ endpoint, signal, ...link }) => async (url, init) => {
  // The SDK probes for an optional SSE stream after notifications/initialized.
  if (init?.method === 'GET') return new Response(null, { status: 405 })
  if (init?.method !== 'POST' || String(url) !== endpoint.href) throw new Error('Invalid workspace provider request')
  const response = await postProvider(endpoint, link, {
    accept: 'application/json, text/event-stream',
    body: init.body,
    signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal,
    version: new Headers(init.headers).get('mcp-protocol-version')
  })
  if (response.status === 202 || response.status === 204) {
    await response.body?.cancel()
    return new Response(null, { status: 202 })
  }
  const { body } = await readResponse(response, link.token, maxResponseBytes)
  return new Response(body, { headers: { 'content-type': 'application/json' } })
}

export const withWorkspaceMcpClient = async ({ endpoint, signal, ...link }, run) => {
  signal.throwIfAborted()
  const client = new Client({ name: 'harness-chat', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: providerFetch({ ...link, endpoint, signal })
  })
  try {
    await client.connect(transport, { signal })
    signal.throwIfAborted()
    return await run(client, signal)
  } finally {
    await client.close()
  }
}
