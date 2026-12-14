const https = require('node:https')
const tls = require('node:tls')
const fs = require('node:fs')
const { services } = require('../runtime')
const { DEFAULTS } = require('../contracts/constants')

const HARNESS_PEER_CA_FILE = process.env.HARNESS_PEER_CA_FILE
const TIMEOUT_MS = 30000
const RESPONSE_BYTES = Math.max(DEFAULTS.maxManifestBytes, DEFAULTS.maxReplayPageBytes, DEFAULTS.chunkBytes)

// path is an absolute /api/peer/... path. Redirects are never followed.
// All failures resolve to a result, and no result includes credentials or error text.
const request = async (peerId, { method = 'GET', path, json, body } = {}) => {
  let connection
  let localPeerId
  try {
    const runtime = services()
    connection = runtime.identities.getPeerConnection(peerId)
    localPeerId = runtime.peerId
  } catch {
    return { ok: false, reason: 'untrusted_peer' }
  }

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
          if (bytes > RESPONSE_BYTES) {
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

module.exports = { request }
