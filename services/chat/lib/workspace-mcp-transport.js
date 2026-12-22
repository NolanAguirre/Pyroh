import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const maxResponseBytes = 8 * 1024 * 1024

const readResponse = async (response, token) => {
  if (Number(response.headers.get('content-length')) > maxResponseBytes) {
    await response.body?.cancel()
    throw new Error('Workspace provider response too large')
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxResponseBytes) throw new Error('Workspace provider response too large')
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks).toString('utf8')
  if (body.includes(token) || JSON.stringify(JSON.parse(body)).includes(token)) {
    throw new Error('Invalid workspace provider response')
  }
  return new Response(body, { headers: { 'content-type': 'application/json' } })
}

// Only the server's endpoint, link and protocol headers may cross this boundary.
const providerFetch = ({ endpoint, accountId, workspaceId, linkId, token, signal }) => async (url, init) => {
  // The SDK probes for an optional SSE stream after notifications/initialized.
  if (init?.method === 'GET') return new Response(null, { status: 405 })
  if (init?.method !== 'POST' || String(url) !== endpoint.href) throw new Error('Invalid workspace provider request')
  const headers = new Headers({
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
    'x-chat-account-id': accountId,
    'x-chat-workspace-id': workspaceId,
    'x-chat-link-id': linkId
  })
  const version = new Headers(init.headers).get('mcp-protocol-version')
  if (version) headers.set('mcp-protocol-version', version)
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: init.body,
    signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal,
    credentials: 'omit',
    redirect: 'error'
  })
  if (response.status === 202 || response.status === 204) {
    await response.body?.cancel()
    return new Response(null, { status: 202 })
  }
  if (!response.ok || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    await response.body?.cancel()
    throw new Error('Workspace provider unavailable')
  }
  return readResponse(response, token)
}

export const withWorkspaceMcpClient = async ({ url, signal, timeout, ...link }, run) => {
  const endpoint = new URL(url)
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error('Invalid workspace provider URL')
  }
  const deadline = AbortSignal.timeout(timeout)
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline
  active.throwIfAborted()
  const client = new Client({ name: 'harness-chat', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: providerFetch({ ...link, endpoint, signal: active })
  })
  try {
    await client.connect(transport, { signal: active })
    active.throwIfAborted()
    return await run(client, active)
  } finally {
    await client.close()
  }
}
