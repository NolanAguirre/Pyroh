const { randomUUID } = require('node:crypto')
const { fileWatcherAccess } = require('../../harness/fileWatcherAccess')
const { DEFAULTS, WATCHER_ACCESS_CAPABILITY, canonicalJson, contractError } = require('../contracts')
const { hash, validateManifest } = require('../content/manifest')
const blobs = require('../http/blobs')
const { load } = require('../flag')

const relativePath = 'spawn.json'
// Allow the server's full 4 MiB JSON request plus room for resolved settings.
// The content reader defaults to one chunk and buffers the entire selected file.
const maxBytes = 4 * 1024 * 1024 + DEFAULTS.maxEnvelopeBytes
const readInput = command => load('content').readCommandContent(command, { relativePath, maxBytes })

const settings = (parent, target, capabilities) => {
  const access = fileWatcherAccess(parent, target.entry?.base || target.mode)
  const supported = capabilities.includes(WATCHER_ACCESS_CAPABILITY)
  // Older peers reject unknown input fields and grant agent mode unrestricted
  // watcher access. Use their original format only when it cannot widen access.
  if (!supported && (access === 'none' || (target.mode === 'agent' && access !== 'write'))) {
    throw contractError('Remote peer cannot enforce file watcher restrictions', 'missing_capability')
  }
  return {
    mode: target.mode, provider: target.provider, model: target.model ?? null,
    ...(supported ? { fileWatcherAccess: access } : {}),
    ...(target.explorationEffort ? { explorationEffort: target.explorationEffort } : {}),
    depth: (parent.spawnDepth ?? parent.depth) + 1,
  }
}

const reasoningOptions = ({ provider, explorationEffort }) => explorationEffort
  ? { [provider]: { reasoningEffort: explorationEffort } } : {}

// Protocol 1.0 carries a content reference. Keep prompts and all native
// settings (including workspace paths) out of lifecycle metadata.
const prepare = async ({ parent, agent, target }) => {
  const { peerId, identities } = load('runtime').services()
  if (agent.workspaceId !== undefined && agent.workspaceId !== parent.workspaceId) {
    throw new Error('Remote spawn uses the target configured for the parent workspace')
  }
  if (agent.imageIds || agent.diagrams) throw new Error('Remote spawn supports text tasks only')
  const destination = identities.resolveTarget({ alias: agent.target, localWorkspaceId: parent.workspaceId, operation: 'spawn' })
  const { capabilities } = await load('compat').hello(destination.peerId)
  const selection = settings(parent, target, capabilities)
  const bytes = Buffer.from(canonicalJson({ task: agent.task, ...selection }))
  if (bytes.length > maxBytes) throw new Error('Remote spawn input exceeds the command read limit')
  const chunks = []
  let start = 0
  while (start < bytes.length) {
    chunks.push(hash(bytes.subarray(start, start + DEFAULTS.chunkBytes)))
    start += DEFAULTS.chunkBytes
  }
  const sha256 = hash(bytes)
  const document = { entries: [{ fileId: randomUUID(), relativePath,
    byteLength: bytes.length, sha256, chunks }] }
  const manifest = Buffer.from(canonicalJson(document))
  const ref = { manifestId: randomUUID(), sha256: hash(manifest), sourcePeerId: peerId,
    byteLength: manifest.length, visibility: 'private' }
  validateManifest(ref, document)
  await blobs.put(sha256, bytes)
  await blobs.put(ref.sha256, manifest)
  return { ref, selection, workspaceId: parent.workspaceId }
}

module.exports = { prepare, settings, readInput, reasoningOptions }
