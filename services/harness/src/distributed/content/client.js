const { request: send } = require('../http/client')
const { services } = require('../runtime')
const { validateContract, canonicalJson } = require('../contracts')
const transfers = require('./transfers')
const { demand, fail, validateManifest } = require('./manifest')

const request = async (peerId, options) => {
  const response = await send(peerId, options)
  if (!response.ok) fail(response.json?.error || response.reason || 'peer_offline', 'Peer content request failed', response.status || 503)
  return response
}
const endpoint = id => `/api/peer/content/${id}`
const context = (peerId, manifest, direction) => {
  validateContract('uuid', peerId)
  validateContract('uuid', manifest.id)
  validateManifest(manifest.content, manifest.document)
  const localPeerId = services().peerId
  demand(peerId !== localPeerId && manifest.content.sourcePeerId === (direction === 'pull' ? peerId : localPeerId),
    'Only direct origin-to-recipient transfers are supported')
  // The local authenticated context is caller-supplied, never sent over HTTP or
  // persisted. Outbound credentials are distinct and cannot authorize locally.
  demand(manifest.local?.auth?.peerId === peerId, 'Local peer authentication required')
  demand(manifest.local.workspaceId === manifest.remote?.remoteWorkspaceId &&
    manifest.local.remoteWorkspaceId === manifest.remote.workspaceId, 'Workspace scopes must be reciprocal')
  const scoped = scope => ({ id: manifest.id, remoteWorkspaceId: scope.remoteWorkspaceId,
    workspaceId: scope.workspaceId, targetAlias: scope.targetAlias, action: 'manifest', content: manifest.content })
  return { auth: manifest.local.auth, local: scoped(manifest.local), remote: scoped(manifest.remote) }
}
const createRemote = (peerId, manifest, remote) => request(peerId, { method: 'POST', path: '/api/peer/content/manifests',
  json: { operation: 'create', request: remote, document: manifest.document } })
const remoteStatus = async (peerId, manifest) => {
  const { json } = await request(peerId, { path: `${endpoint(manifest.id)}/status` })
  demand(json?.id === manifest.id && Array.isArray(json.chunks), 'Invalid transfer status')
  return json
}
const finalizeRemote = (peerId, id) => request(peerId, { method: 'POST', path: `${endpoint(id)}/finalize`, json: {} })

const pull = async (peerId, manifest) => {
  const { auth, local, remote } = context(peerId, manifest, 'pull')
  await createRemote(peerId, manifest, remote)
  const remoteManifest = await request(peerId, { method: 'POST', path: '/api/peer/content/manifests',
    json: { operation: 'read', id: manifest.id } })
  demand(canonicalJson(remoteManifest.json) === canonicalJson({ content: manifest.content, document: manifest.document }),
    'Remote manifest changed', 'hash_mismatch')
  await transfers.create(auth, { request: local, document: manifest.document })
  await remoteStatus(peerId, manifest)
  const present = new Set(transfers.status(auth, manifest.id).chunks.map(chunk => `${chunk.fileId}:${chunk.index}`))
  for (const entry of manifest.document.entries) {
    for (const [index] of entry.chunks.entries()) {
      if (present.has(`${entry.fileId}:${index}`)) continue
      const response = await request(peerId, { path: `${endpoint(manifest.id)}/chunks/${entry.fileId}/${index}` })
      await transfers.putChunk(auth, manifest.id, entry.fileId, index, response.body)
    }
  }
  // Reconcile source receipts after a crash even when all local chunks existed.
  // Source completion is optional for consumption, but required for success.
  await finalizeRemote(peerId, manifest.id)
  return transfers.finalize(auth, manifest.id)
}
const push = async (peerId, manifest) => {
  const { auth, local, remote } = context(peerId, manifest, 'push')
  await transfers.create(auth, { request: local, document: manifest.document })
  await createRemote(peerId, manifest, remote)
  const remoteState = await remoteStatus(peerId, manifest)
  const present = new Set(remoteState.chunks.map(chunk => `${chunk.fileId}:${chunk.index}`))
  for (const entry of manifest.document.entries) {
    for (const [index] of entry.chunks.entries()) {
      if (present.has(`${entry.fileId}:${index}`)) continue
      const bytes = await transfers.getChunk(auth, manifest.id, entry.fileId, index)
      await request(peerId, { method: 'PUT', path: `${endpoint(manifest.id)}/chunks/${entry.fileId}/${index}`, body: bytes })
    }
  }
  const result = await finalizeRemote(peerId, manifest.id)
  // A remote receipt can outlive local chunk recording only if local storage
  // was lost. Do not invent receipts or report local completion in that case.
  await transfers.finalize(auth, manifest.id)
  return result.json
}

module.exports = { pull, push }
