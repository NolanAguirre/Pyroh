const { createHash, createPublicKey, verify } = require('node:crypto')
const { HANDOFF_PROTOCOL, HANDOFF_DEFAULTS } = require('./constants')
const { validateContract, canonicalJson, contentDigest, contractError, requireNegotiatedProtocol } = require('./protocol')

const demand = (condition, message, code = 'invalid_contract') => {
  if (!condition) throw contractError(message, code)
}
const same = (left, right) => canonicalJson(left) === canonicalJson(right)
const clone = value => JSON.parse(canonicalJson(value))
const statementSchema = statement => {
  demand(['ownership_release', 'ownership_acceptance'].includes(statement?.kind), 'Unknown ownership statement')
  return statement.kind === 'ownership_release' ? 'ownershipReleaseStatement' : 'ownershipAcceptanceStatement'
}

// Producers may sign transaction candidates after quiescence/import validation,
// but must never expose them before the matching durable commit. No key
// generation, signing, trust enrollment, I/O or runtime effects live here.
const ownershipSigningPayload = (statement, keyId) => {
  validateContract(statementSchema(statement), statement)
  validateContract('digest', keyId)
  return canonicalJson({ domain: HANDOFF_DEFAULTS.signatureDomain, keyId, statement })
}
const ownershipStatementDigest = statement => {
  validateContract(statementSchema(statement), statement)
  return contentDigest(statement)
}
const ownershipRecordKey = statement => {
  validateContract(statementSchema(statement), statement)
  return `${statement.sessionId}:${statement.handoffId}`
}

// trustedKey is local trust-store output, never a key supplied by the wire
// record. The caller rechecks revocation and workspace grants under its access
// lock at the storage commit boundary, including on retries.
const verifyOwnershipSignature = (record, trustedKey) => {
  const schema = statementSchema(record?.statement)
  validateContract(schema === 'ownershipReleaseStatement' ? 'ownershipRelease' : 'ownershipAcceptance', record)
  const signer = record.statement.kind === 'ownership_release' ? record.statement.from.peerId : record.statement.owner.peerId
  demand(trustedKey?.peerId === signer && trustedKey.keyId === record.authentication.keyId,
    'Ownership signer is not the trusted peer/key', 'untrusted_peer')
  let valid = false
  try {
    const key = trustedKey.publicKey?.type === 'public' ? trustedKey.publicKey : createPublicKey(trustedKey.publicKey)
    const keyId = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex')
    valid = key.asymmetricKeyType === 'ed25519' && keyId === trustedKey.keyId && verify(null,
      Buffer.from(ownershipSigningPayload(record.statement, record.authentication.keyId), 'utf8'),
      key, Buffer.from(record.authentication.signature, 'hex'))
  } catch { valid = false }
  demand(valid, 'Invalid ownership signature', 'untrusted_peer')
  return ownershipStatementDigest(record.statement)
}

// authorization is current local access-layer output, not wire evidence. Both
// endpoint mappings must be explicit, including for same-peer recovery.
const verifyOwnershipRelease = (release, { negotiated, trustedKey, authorization }) => {
  validateContract('ownershipRelease', release)
  requireNegotiatedProtocol(HANDOFF_PROTOCOL, negotiated, { transferred: true })
  const statement = release.statement
  demand(authorization?.action === 'ownership_handoff' && authorization.sessionId === statement.sessionId &&
    same(authorization.from, statement.from) && same(authorization.to, statement.to),
  'Current explicit handoff workspace authorization required', 'workspace_denied')
  return verifyOwnershipSignature(release, trustedKey)
}

// Storage calls this before accepting any NEW ordinary effect/write, while
// holding its ownership fence. Do not cache the result as an execution permit.
const validateOwnershipFence = (state, { sessionId, owner, workspaceId, protocol }) => {
  validateContract('ownershipState', state)
  validateContract('owner', owner)
  validateContract('protocol', protocol)
  demand(state.sessionId === sessionId, 'Ownership session mismatch', 'id_conflict')
  demand(owner.epoch === state.current.epoch, 'Stale ownership epoch', 'stale_epoch')
  demand(owner.peerId === state.current.peerId, 'Wrong assigned peer', 'wrong_owner')
  demand(workspaceId === state.current.workspaceId, 'Wrong assigned workspace', 'workspace_denied')
  demand(state.phase === 'active', 'Owner is quiescing or durably released', 'owner_busy')
  demand(state.current.epoch === 1 || protocol.minor === HANDOFF_PROTOCOL.minor,
    'Transferred/recovered session requires v1.1', 'incompatible_version')
  return state
}

// Pure candidate states only. The consumer must compare-and-swap the EXACT
// input revision and atomically persist the candidate with its other effects.
const quiescingOwnershipState = (current, handoffId) => {
  validateContract('ownershipState', current)
  validateContract('uuid', handoffId)
  demand(current.phase === 'active', 'Ownership is already quiescing/released', 'owner_busy')
  demand(current.revision <= Number.MAX_SAFE_INTEGER - 3 && current.current.epoch < Number.MAX_SAFE_INTEGER,
    'Ownership counters exhausted')
  return validateContract('ownershipState', {
    ...clone(current), phase: 'quiescing', revision: current.revision + 1,
    handoff: { handoffId, releaseSha256: null },
  })
}
const releasedOwnershipState = (current, release, context) => {
  validateContract('ownershipState', current)
  const digest = verifyOwnershipRelease(release, context)
  const statement = release.statement
  demand(current.phase === 'quiescing', 'Release requires the quiescing fence', 'owner_busy')
  demand(current.sessionId === statement.sessionId && same(current.origin, statement.origin) &&
    same(current.ancestry, statement.ancestry), 'Release changed immutable session identity', 'id_conflict')
  demand(same(current.current, statement.from) && current.revision === statement.expectedRevision &&
    current.predecessorReleaseSha256 === statement.predecessorReleaseSha256,
  'Release does not match current ownership', 'stale_epoch')
  demand(current.handoff.handoffId === statement.handoffId, 'Release changed handoff ID', 'id_conflict')
  return validateContract('ownershipState', {
    ...clone(current), phase: 'released', revision: current.revision + 1,
    handoff: { handoffId: statement.handoffId, releaseSha256: digest },
  })
}
const verifyOwnershipAcceptance = (acceptance, release, context) => {
  const digest = verifyOwnershipRelease(release, context)
  verifyOwnershipSignature(acceptance, context.successorTrustedKey)
  const statement = acceptance.statement
  const source = release.statement
  demand(statement.kind === 'ownership_acceptance', 'Expected ownership acceptance')
  demand(statement.handoffId === source.handoffId && statement.sessionId === source.sessionId &&
    statement.releaseSha256 === digest && same(statement.owner, source.to) &&
    statement.checkpointSha256 === source.checkpoint.sha256 && statement.revision === source.expectedRevision + 2,
  'Acceptance does not match released ownership', 'id_conflict')
  // Wall clocks do not order commits across peers. Causality comes from the
  // signed release digest, never activatedAt >= releasedAt or a timeout.
  return statement
}
const activatedOwnershipState = (released, release, acceptance, context) => {
  validateContract('ownershipState', released)
  const accepted = verifyOwnershipAcceptance(acceptance, release, context)
  const source = release.statement
  demand(released.phase === 'released' && released.sessionId === source.sessionId &&
    same(released.current, source.from) && same(released.origin, source.origin) &&
    same(released.ancestry, source.ancestry) && released.revision === source.expectedRevision + 1 &&
    released.predecessorReleaseSha256 === source.predecessorReleaseSha256 &&
    released.handoff.handoffId === source.handoffId && released.handoff.releaseSha256 === accepted.releaseSha256,
  'Activation requires the exact durable release', 'stale_epoch')
  return validateContract('ownershipState', {
    ...clone(released), current: clone(source.to), phase: 'active', revision: accepted.revision,
    predecessorReleaseSha256: accepted.releaseSha256, handoff: null,
  })
}

// Call after authentication, before transition/time checks. A replay response
// never applies its historical state over the current ownership record.
const ownershipReplayOutcome = (record, saved) => {
  const schema = statementSchema(record?.statement) === 'ownershipReleaseStatement' ? 'ownershipRelease' : 'ownershipAcceptance'
  validateContract(schema, record)
  if (saved === null) return null
  validateContract(schema, saved)
  demand(ownershipRecordKey(record.statement) === ownershipRecordKey(saved.statement) && same(record, saved),
    'Ownership receipt ID was reused with different content', 'id_conflict')
  return { outcome: 'applied', record: clone(saved), newEffects: 0 }
}

module.exports = {
  ownershipSigningPayload, ownershipStatementDigest, ownershipRecordKey,
  verifyOwnershipSignature, verifyOwnershipRelease, verifyOwnershipAcceptance,
  validateOwnershipFence, quiescingOwnershipState, releasedOwnershipState,
  activatedOwnershipState, ownershipReplayOutcome,
}
