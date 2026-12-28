const https = require('node:https')
const tls = require('node:tls')
const fs = require('node:fs')
const { services } = require('../runtime')
const { DEFAULTS } = require('../contracts/constants')
const { freeze, canonicalJson, contractError, validateContract, validateSequence } = require('../contracts')
const { commandGrant } = require('../identity/commandGrants')
const { validateManifest } = require('../content/manifest')
const { createHello, validatePage, checkHello, expect, acknowledgement } = require('../peers/protocol')

const HARNESS_PEER_CA_FILE = process.env.HARNESS_PEER_CA_FILE
const TIMEOUT_MS = 30000
const RESPONSE_BYTES = Math.max(DEFAULTS.maxManifestBytes, DEFAULTS.maxReplayPageBytes, DEFAULTS.chunkBytes)

// path is an absolute /api/peer/... path. Redirects are never followed.
// All failures resolve to a result, and no result includes credentials or error text.
const request = async (peerId, options = {}) => {
  let connection
  let localPeerId
  try {
    const runtime = services()
    connection = runtime.identities.getPeerConnection(peerId)
    localPeerId = runtime.peerId
  } catch {
    return { ok: false, reason: 'untrusted_peer' }
  }

  return send(connection, localPeerId, options)
}

const send = (connection, localPeerId, { method = 'GET', path, json, body }, limit = RESPONSE_BYTES) => {
  let url
  let payload
  let ca
  try {
    const origin = new URL(connection.endpoint)
    url = new URL(path, origin)
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash ||
        typeof path !== 'string' || !path.startsWith('/api/peer/') || url.origin !== origin.origin || url.username || url.password ||
        url.hash || !url.pathname.startsWith('/api/peer/') || (json !== undefined && body !== undefined)) {
      return { ok: false, reason: 'invalid_request' }
    }
    if (json !== undefined) {
      const encoded = JSON.stringify(json)
      if (encoded === undefined) return { ok: false, reason: 'invalid_request' }
      payload = Buffer.from(encoded)
    } else if (body !== undefined) {
      if (typeof body !== 'string' && !(body instanceof Uint8Array)) return { ok: false, reason: 'invalid_request' }
      payload = Buffer.from(body)
    }
  } catch {
    return { ok: false, reason: 'invalid_request' }
  }
  try {
    if (HARNESS_PEER_CA_FILE) ca = [...tls.rootCertificates, fs.readFileSync(HARNESS_PEER_CA_FILE, 'utf8')]
  } catch {
    return { ok: false, reason: 'peer_tls_config' }
  }

  return new Promise(resolve => {
    let outgoing
    let timer
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const offline = () => finish({ ok: false, reason: 'peer_offline' })
    try {
      const headers = { authorization: `Bearer ${connection.credential}`, 'x-harness-peer-id': localPeerId }
      if (payload !== undefined) {
        headers['content-type'] = json !== undefined ? 'application/json' : 'application/octet-stream'
        headers['content-length'] = payload.length
      }
      outgoing = https.request(url, { method, headers, ca, rejectUnauthorized: true }, incoming => {
        const chunks = []
        let bytes = 0
        incoming.on('data', chunk => {
          bytes += chunk.length
          if (bytes > limit) {
            finish({ ok: false, reason: 'response_too_large' })
            incoming.destroy()
            outgoing.destroy()
            return
          }
          chunks.push(chunk)
        })
        incoming.on('error', offline)
        incoming.on('aborted', offline)
        incoming.on('end', () => {
          if (settled) return
          const status = incoming.statusCode
          const result = { ok: status >= 200 && status < 300, status, headers: incoming.headers, body: Buffer.concat(chunks) }
          if (!result.ok) result.reason = 'peer_http_error'
          if (result.body.length && /^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(incoming.headers['content-type'] || '')) {
            try { result.json = JSON.parse(result.body.toString('utf8')) }
            catch { result.ok = false
              result.reason = 'invalid_response'
            }
          }
          finish(result)
        })
      })
      outgoing.on('error', offline)
      // Wall-clock deadline also covers DNS, TLS and a peer trickling response bytes.
      timer = setTimeout(() => {
        offline()
        outgoing.destroy()
      }, TIMEOUT_MS)
      outgoing.end(payload)
    } catch {
      offline()
      outgoing?.destroy()
    }
  })
}

// Only this client can mint an exchange handle. No bearer is retained on it.
// Never allow a wire object to stand in for a completed HTTPS exchange.
const exchanges = new WeakMap()

const verifiedPage = context => {
  const exchange = exchanges.get(context)
  expect(exchange, 'untrusted_peer')
  return exchange
}

const currentConnection = trust => {
  const connection = services().identities.getPullConnection(trust.peerId)
  expect(canonicalJson(connection.trust) === canonicalJson(trust), 'untrusted_peer')
  return connection
}

const checkResponse = (result, hello, trust) => {
  if (result.status === 410 && result.json?.error === 'replay_unavailable') {
    currentConnection(trust)
    checkHello(result.json.hello, hello, trust.peerId)
    expect(result.json.recipient === hello.peerId, 'untrusted_peer')
    throw contractError('Peer replay unavailable', 'replay_unavailable')
  }
  expect(result.ok && result.json && result.body.length <= DEFAULTS.maxReplayPageBytes, result.reason || 'invalid_response')
}

const pullPage = async (peerId, after) => {
  validateSequence(after)
  const { identities, peerId: local } = services()
  const connection = identities.getPullConnection(peerId)
  expect(connection.trust.local === local, 'untrusted_peer')
  const hello = createHello(local, Date.now())
  const query = new URLSearchParams({ after, hello: JSON.stringify(hello) })
  const result = await send(connection, local, { path: `/api/peer/envelopes?${query}` })
  const received = Date.now()
  checkResponse(result, hello, connection.trust)
  const page = result.json
  validatePage(page, hello, peerId, after)
  const context = {}
  exchanges.set(context, freeze({ trust: connection.trust, page, offset: page.hello.issuedAt - received }))
  return context
}

const acknowledgePage = async context => {
  const { trust, page } = verifiedPage(context)
  const connection = currentConnection(trust)
  const hello = createHello(trust.local, Date.now())
  const ack = acknowledgement(page)
  const result = await send(connection, trust.local, {
    method: 'POST', path: '/api/peer/acknowledgements', json: { hello, ...ack },
  })
  checkResponse(result, hello, trust)
  checkHello(result.json.hello, hello, trust.peerId)
  expect(result.json.recipient === trust.local && result.json.through === ack.through && result.json.digest === ack.digest)
}

// A grant is evidence only inside the same authenticated exchange. Keep
// credentials out of the handle, the grant and all durable transfer state.
const contentPulls = new WeakMap()
const isContentPull = handle => contentPulls.has(handle)
const verifiedContent = handle => {
  const proof = contentPulls.get(handle)
  expect(proof, 'untrusted_peer')
  return proof
}
const fetchContent = async (exchange, options, limit) => {
  const { trust } = verifiedPage(exchange)
  const result = await send(currentConnection(trust), trust.local, options, limit)
  currentConnection(trust)
  expect(result.ok, result.status === 403 ? 'workspace_denied' : result.reason || 'invalid_response')
  return result
}
const pullCommandManifest = async (exchange, command, ref) => {
  const { trust } = verifiedPage(exchange)
  const scope = services().identities.prepareCommandPull(exchange, command, ref)
  const content = freeze(scope.request.content)
  const hello = createHello(trust.local, Date.now())
  const grant = commandGrant(command, content)
  // Bound the wrapper separately so a maximum-size canonical manifest fits.
  const { json } = await fetchContent(exchange, {
    method: 'POST', path: '/api/peer/content/commands',
    json: { hello, commandId: command.id, commandSha256: grant.commandSha256, manifestId: content.manifestId },
  }, content.byteLength + 2048)
  expect(json?.grant && canonicalJson(json.grant) === canonicalJson(grant), 'workspace_denied')
  validateManifest(content, json.document)
  const handle = Object.freeze({ peerId: trust.peerId })
  contentPulls.set(handle, freeze({ exchange, command, ref: content, scope }))
  return { handle, document: json.document }
}
const pullCommandChunk = async (handle, fileId, index) => {
  const { exchange, ref } = verifiedContent(handle)
  validateContract('uuid', fileId)
  expect(Number.isSafeInteger(index) && index >= 0 && index < DEFAULTS.maxChunksPerFile)
  const path = `/api/peer/content/${ref.manifestId}/chunks/${fileId}/${index}`
  const result = await fetchContent(exchange, { path }, DEFAULTS.chunkBytes)
  return result.body
}
const finishCommandPull = async handle => {
  const { exchange, ref } = verifiedContent(handle)
  const path = `/api/peer/content/${ref.manifestId}/finalize`
  const { json } = await fetchContent(exchange, { method: 'POST', path, json: {} })
  expect(json?.id === ref.manifestId && json.state === 'complete' && json.proof?.manifestSha256 === ref.sha256)
}

// Question events can still be awaiting application after a restart. Pin
// the connection for the whole read without retaining the pull credential.
const questionRequest = (peerId, authorize) => {
  const { trust } = services().identities.getPullConnection(peerId)
  return async (options, limit) => {
    authorize()
    const response = await send(currentConnection(trust), trust.local, options, limit)
    currentConnection(trust)
    authorize()
    expect(response.ok, response.status === 403 ? 'workspace_denied' : 'content_pending')
    return response
  }
}

module.exports = { request, pullPage, verifiedPage, acknowledgePage, questionRequest,
  isContentPull, verifiedContent, pullCommandManifest, pullCommandChunk, finishCommandPull }
