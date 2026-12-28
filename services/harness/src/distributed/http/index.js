const express = require('express')
const { enabled, load } = require('../flag')
const { DEFAULTS } = require('../contracts/constants')
const { authenticate, localAdministration } = require('./auth')

const peerRouter = express.Router()
const adminRouter = express.Router()
const mounted = new WeakSet()
const methods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options'])
const jsonBody = express.json({ limit: DEFAULTS.maxManifestBytes, inflate: false })
const rawBody = express.raw({ type: () => true, limit: DEFAULTS.chunkBytes, inflate: false })

const wrap = handler => (req, res, next) => Promise.resolve().then(() => handler(req, res, next)).catch(next)

const addRoute = (router, method, path, handler, raw = false) => {
  const verb = String(method).toLowerCase()
  if (!methods.has(verb) || typeof path !== 'string' || !path.startsWith('/') || typeof handler !== 'function') {
    throw new Error('Invalid distributed HTTP route')
  }
  router[verb](path, raw ? rawBody : jsonBody, wrap((req, res, next) => {
    if (raw) {
      req.body = req.body || Buffer.alloc(0)
      req.rawBody = req.body
    }
    return handler(req, res, next)
  }))
}

// Paths are relative to /api/peer and /api/distributed, respectively.
const addPeerRoute = (method, path, handler, options = {}) => {
  addRoute(peerRouter, method, path, (req, res, next) => {
    if (path !== '/ping') {
      const compat = load('compat')
      if (!compat) return res.status(503).json({ error: 'distributed_disabled' })
      res.set('Cache-Control', 'no-store')
      res.set('X-Harness-Peer-Instance', compat.instance())
      if (path !== '/hello') req.peerAgreement = compat.authorize(req)
    }
    return handler(req, res, next)
  }, options.raw === true)
}
const addAdminRoute = (method, path, handler) => addRoute(adminRouter, method, path, handler)

const notFound = (_req, res) => res.status(404).json({ error: 'not_found' })
const respondError = (error, req, res, _next) => {
  if (res.headersSent) {
    res.destroy()
    return
  }
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500
  const reason = { 400: 'invalid_request', 401: 'untrusted_peer', 403: 'forbidden', 404: 'not_found',
    409: 'conflict', 413: 'body_too_large', 415: 'unsupported_media_type' }[status] || 'internal_error'
  if (['incompatible_version', 'missing_capability', 'clock_skew'].includes(error?.code)) {
    if (req.peerAgreement) load('compat').reject(req, error.code)
    return res.status(409).json({ error: error.code })
  }
  const contentReasons = new Set(['content_invalid', 'content_pending', 'content_missing', 'content_conflict',
    'hash_mismatch', 'workspace_denied', 'untrusted_peer', 'id_conflict', 'stale_state', 'distributed_disabled'])
  res.status(status).json({ error: contentReasons.has(error?.code) ? error.code : reason })
}

const mount = app => {
  if (!enabled() || mounted.has(app)) return
  const compat = load('compat')
  if (!compat) return
  try { compat.start() } catch {
    process.stderr.write('distributed peer instance unavailable\n')
    return
  }
  app.use('/api/peer', wrap(authenticate), peerRouter, notFound, respondError)
  app.use('/api/distributed', wrap(localAdministration), adminRouter, notFound, respondError)
  mounted.add(app)
}

addPeerRoute('GET', '/ping', require('../../routes/peerPing'))
addPeerRoute('GET', '/hello', require('../../routes/peerHello'))
addPeerRoute('GET', '/envelopes', require('../../routes/peerEnvelopes'))
addPeerRoute('POST', '/acknowledgements', require('../../routes/peerAcknowledgements'))
addPeerRoute('POST', '/content/manifests', require('../../routes/peerContentManifest'))
addPeerRoute('POST', '/content/commands', require('../../routes/peerCommandContent'))
addPeerRoute('POST', '/content/questions', require('../../routes/peerQuestionContent'))
addPeerRoute('POST', '/content/results', require('../../routes/peerResultContent'))
addPeerRoute('PUT', '/content/:id/chunks/:fileId/:index', require('../../routes/peerContentChunk'), { raw: true })
addPeerRoute('GET', '/content/:id/chunks/:fileId/:index', require('../../routes/peerContentChunk'))
addPeerRoute('GET', '/content/:id/status', require('../../routes/peerContentStatus'))
addPeerRoute('POST', '/content/:id/finalize', require('../../routes/peerContentFinalize'))

addAdminRoute('GET', '/peers', require('../../routes/distributedPeers'))
addAdminRoute('POST', '/peers', require('../../routes/distributedPeerEnroll'))
addAdminRoute('POST', '/peers/:peerId/credential', require('../../routes/distributedPeerCredential'))
addAdminRoute('POST', '/peers/:peerId/rotate', require('../../routes/distributedPeerRotate'))
addAdminRoute('DELETE', '/peers/:peerId', require('../../routes/distributedPeerRevoke'))
addAdminRoute('POST', '/workspaces', require('../../routes/distributedWorkspaceExport'))
addAdminRoute('DELETE', '/workspaces/:alias', require('../../routes/distributedWorkspaceDisable'))
addAdminRoute('POST', '/targets', require('../../routes/distributedTarget'))
addAdminRoute('GET', '/status', require('../../routes/distributedStatus'))
addAdminRoute('GET', '/questions/:sessionId', require('../../routes/distributedQuestions'))
addAdminRoute('POST', '/questions/:sessionId/:questionId/answer', require('../../routes/distributedQuestionAnswer'))

module.exports = { mount, addPeerRoute, addAdminRoute }
