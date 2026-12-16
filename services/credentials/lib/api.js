import { createHash } from 'node:crypto'
import { deadlineMs, errors, imports, maxSecretBytes, tokenBytes, validBinding } from '../client/protocol.js'
import { admin } from '../routes/admin.js'
import { bind } from '../routes/bind.js'
import { metadata } from '../routes/metadata.js'
import { use } from '../routes/use.js'

const routeFor = path => {
  if (path === '/v1/service/use') return use
  if (path === '/v1/service/bind') return bind
  if (path === '/v1/service/metadata') return metadata
  if (path.startsWith('/v1/admin/')) return admin(path)
}

const json = (response, status, data) => {
  if (response.destroyed || response.headersSent) return
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(data))
}

// POST over the owner-only socket. Only non-secret scope fields travel in headers.
// The body starts with a fixed-size binary identity token, then optional import bytes.
const receive = async (request, body) => {
  let offset = 0
  for await (const chunk of request) {
    try {
      if (offset + chunk.length > body.length) throw new Error('invalid_request')
      chunk.copy(body, offset)
      offset += chunk.length
    } finally {
      chunk.fill(0)
    }
  }
  if (offset !== body.length) throw new Error('invalid_request')
}

export const api = async (store, request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Connection', 'close')
  const timer = setTimeout(() => response.destroy(), deadlineMs)
  response.once('close', () => clearTimeout(timer))
  let body
  let submitted = false
  try {
    const route = request.method === 'POST' && routeFor(request.url)
    if (!route) return json(response, 404, { error: 'not_found' })
    const length = Number(request.headers['content-length'])
    if (request.headers['content-type'] !== 'application/octet-stream' ||
        !Number.isInteger(length) || length < tokenBytes || length > maxSecretBytes + tokenBytes ||
        imports.includes(route.action) !== (length > tokenBytes)) throw new Error('invalid_request')
    const binding = JSON.parse(request.headers['x-credential-binding'])
    if (!validBinding(route.action, binding)) throw new Error('invalid_request')
    body = Buffer.alloc(length)
    await receive(request, body)
    const digest = createHash('sha256').update(body.subarray(0, tokenBytes)).digest()
    body.fill(0, 0, tokenBytes)
    submitted = true
    const data = await route.handle(store, { kind: route.kind, digest }, binding, body.subarray(tokenBytes), response)
    if (route !== use) json(response, 200, data)
  } catch (error) {
    let code = submitted ? 'credentials_unavailable' : 'invalid_request'
    if (submitted && errors.has(error.message)) code = error.message
    if (!submitted) {
      try {
        await store.reject()
      } catch {
        code = 'storage_unavailable'
      }
    }
    json(response, errors.get(code), { error: code })
  } finally {
    body?.fill(0)
  }
}
