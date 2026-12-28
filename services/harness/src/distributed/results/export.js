const { grantFor } = require('../identity/resultGrants')
const { randomUUID } = require('node:crypto')
const { DEFAULTS, canonicalJson, contentDigest, resultDeliveryKey } = require('../contracts')
const { demand, hash, validateManifest } = require('../content/manifest')
const { load } = require('../flag')
const blobs = require('../http/blobs')
const store = require('../../store/sessionStore')
const config = require('../../config')

const statusOf = status => ['completed', 'finished'].includes(status) ? 'completed'
  : ['cancelled', 'stopped'].includes(status) ? 'cancelled' : 'failed'


const entryFor = async ({ name, sha256, bytes }) => {
  const chunks = []
  let offset = 0
  while (offset < bytes) {
    const end = Math.min(bytes, offset + DEFAULTS.chunkBytes)
    const stream = await blobs.openRegular(sha256, { start: offset, end: end - 1, byteLength: bytes })
    const parts = []
    for await (const part of stream) parts.push(part)
    const chunk = Buffer.concat(parts)
    demand(chunk.length === end - offset, 'Result export truncated')
    chunks.push(hash(chunk))
    offset = end
  }
  return { fileId: randomUUID(), relativePath: name, sha256, byteLength: bytes, chunks }
}

const saveJson = async (name, value) => {
  const bytes = Buffer.from(canonicalJson(value))
  const sha256 = hash(bytes)
  await blobs.put(sha256, bytes)
  return entryFor({ name, sha256, bytes: bytes.length })
}

const makeEvent = (mapping, result, entries, checkpoint) => {
  const document = { entries }
  const content = { sourcePeerId: mapping.owner.peerId, manifestId: randomUUID(), visibility: 'private',
    sha256: contentDigest(document), byteLength: Buffer.byteLength(canonicalJson(document)) }
  const { bytes } = validateManifest(content, document)
  const syncBoundary = checkpoint ? { manifest: content, transcriptThrough: String(checkpoint.seq) } : null
  const event = load('spawn').ownerEvent(mapping, 'completion', { ...result, content, syncBoundary },
    { syncBoundary, occurredAt: Math.max(result.completedAt, Date.now()) })
  return { event, document, bytes }
}

const prepare = async (mapping, run, resultId) => {
  const { sessionId, runId, localSessionId, localRunId, owner, target, ancestry, dontReturn } = mapping
  const child = { peerId: owner.peerId, workspaceId: target.workspaceId, sessionId, runId }
  const result = { resultId, child, parent: ancestry.parent, status: statusOf(run.status),
    completedAt: run.endedAt, dontReturn }
  const key = resultDeliveryKey({ ...result, content: null, syncBoundary: null })
  const metadata = { key, resultId, child, status: run.status, startedAt: run.startedAt, endedAt: run.endedAt,
    usage: run.usage ?? null, durationMs: run.durationMs ?? Math.max(0, run.endedAt - run.startedAt) }
  const inline = { ...metadata, result: run.result ?? null, error: run.error ?? null }
  // Protocol 1.0 has no free-form result fields. The authenticated response
  // carries the exact event and its private file together when both fit.
  if (Buffer.byteLength(canonicalJson(inline)) <= DEFAULTS.maxEnvelopeBytes) {
    const small = makeEvent(mapping, result, [await saveJson('result.json', inline)])
    const event = { ...small.event, sequence: DEFAULTS.maxSequence }
    const response = { event, grant: grantFor(event), document: small.document, inline }
    if (Buffer.byteLength(canonicalJson(response)) <= DEFAULTS.maxEnvelopeBytes) return small
  }
  const exported = await load('transcripts').buildExport({ sessionId: localSessionId, runId: localRunId, blobs })
  const entries = []
  for (const entry of exported.entries) entries.push(await entryFor(entry))
  entries.push(await saveJson('metadata.json', { ...metadata, exported }))
  return makeEvent(mapping, result, entries, exported.checkpoint)
}

const publish = async mapping => {
  const { localSessionId, localRunId, sessionId, runId, remoteParent, aggregate } = mapping
  if (aggregate.activeEffect || mapping.session.delegationDetached) return
  const { storage, identities } = load('runtime').services()
  const run = store.loadRun(localSessionId, localRunId, config.writeDir)
  if (!run?.endedAt || run.sessionId !== localSessionId || run.id !== localRunId) return
  const resultId = identities.ensureEntity({ kind: 'result', localId: runId }).distributedId
  if (storage.getResult(resultId)) return
  const { event, bytes } = await prepare(mapping, run, resultId)
  await blobs.put(event.payload.content.sha256, bytes)
  require('../../harness/delegation').withDeliveryLock(localSessionId, () => {
    const fresh = load('spawn').ownerFor(sessionId)
    if (!fresh || fresh.aggregate.activeEffect || fresh.runId !== runId || fresh.localRunId !== localRunId ||
        fresh.localSessionId !== localSessionId || storage.getResult(resultId)) return
    const current = store.loadRun(localSessionId, localRunId, config.writeDir)
    demand(current && contentDigest(current) === contentDigest(run), 'Terminal run changed', 'stale_state')
    identities.grantResultContent(event)
    storage.recordResult({ result: event.payload, event, recipients: [remoteParent.peerId] })
  }, { nonblock: true })
}

const publishResults = async () => {
  for (const mapping of load('spawn').listOwners()) {
    try { await publish(mapping) } catch {
      process.stderr.write('distributed result publication deferred\n')
    }
  }
}

module.exports = { publishResults, statusOf }
