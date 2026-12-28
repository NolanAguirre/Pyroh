const config = require('../../config')
const { DEFAULTS } = require('../contracts')
const { load } = require('../flag')
const { peerFiles } = require('./files')
const { registerHandler, registerNativeReceipt, dispatch } = require('./handlers')

const active = new Set()
const reasons = new Set(['peer_offline', 'peer_http_error', 'peer_tls_config', 'workspace_denied',
  'incompatible_version', 'missing_capability', 'clock_skew', 'invalid_response', 'response_too_large',
  'untrusted_peer', 'wrong_owner', 'id_conflict', 'replay_unavailable', 'invalid_contract', 'storage_full'])

const dispatchOffline = async (runtime, remote, progress) => {
  if (!progress.more && progress.lastContactAt !== null && progress.reason === 'peer_offline') {
    await dispatch(runtime, remote)
  }
}

const reconcile = async (runtime, remote) => {
  const { storage, peerId } = runtime
  const files = peerFiles({ writeDir: config.writeDir, peerId }, remote)
  const progress = files.readProgress()
  if (progress.reason === 'replay_unavailable') return
  if (progress.retryAt > Date.now()) return dispatchOffline(runtime, remote, progress)
  const { pullPage, verifiedPage, acknowledgePage } = require('../http/client')
  let saved
  try {
    const compat = load('compat')
    await compat.hello(remote)
    const exchange = await pullPage(remote, progress.cursor).catch(async error => {
      if (!error.restarted) throw error
      await compat.hello(remote)
      return pullPage(remote, progress.cursor)
    })
    const { page } = verifiedPage(exchange)
    if (page.items.length) {
      await require('../content').pullCommandContent(exchange)
      storage.acceptPulledPage(exchange)
      await acknowledgePage(exchange)
    }
    saved = storage.commitPeerCursor(exchange)
  } catch (error) {
    const unavailable = error.code === 'replay_unavailable'
    const delay = Math.min(DEFAULTS.retryMaxMs, Math.max(DEFAULTS.retryMinMs, (progress.delay || 0) * 2))
    const current = files.readProgress()
    if (current.cursor === progress.cursor && current.reason !== 'replay_unavailable') {
      const reason = reasons.has(error.code) ? error.code : 'sync_failed'
      const failed = files.writeProgress({ ...current, reason, delay, retryAt: unavailable ? null : Date.now() + delay })
      return dispatchOffline(runtime, remote, failed)
    }
    return
  }
  // Drain the reconnect backlog (including later stop/cancel intents) before
  // handing unstarted work to an adapter.
  if (!saved.more) await dispatch(runtime, remote)
}

const step = () => {
  const runtime = require('../runtime').services()
  const peers = runtime.identities.publicConfiguration().peers
  for (const { peerId, enabled } of peers) {
    if (!enabled || active.has(peerId)) continue
    active.add(peerId)
    // No network wait belongs to tick(), or to an identity or storage lock.
    setImmediate(() => {
      reconcile(runtime, peerId)
        .catch(() => process.stderr.write('distributed peer reconciliation deferred\n'))
        .finally(() => active.delete(peerId))
    })
  }
  if (peers.length) {
    runtime.storage.reconcileInvalidations()
    runtime.storage.reconcileAuthorizations()
  }
}

module.exports = { step, registerHandler, registerNativeReceipt }
