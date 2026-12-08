const { createHash } = require('node:crypto')
const { schemas } = require('./schemas')
const { PROTOCOL, HANDOFF_PROTOCOL, HANDOFF_CAPABILITY, CAPABILITIES, REQUIRED_CAPABILITIES, DEFAULTS } = require('./constants')

const contractError = (message, code = 'invalid_contract') => Object.assign(new Error(message), { code, status: 400 })
const demand = (condition, message, code) => {
  if (!condition) throw contractError(message, code)
}
const plainObject = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value))

// Canonical wire identity: sorted object keys, unchanged array order, JSON
// string/number encoding, no undefined, nonfinite numbers or non-JSON objects.
const canonicalJson = value => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) {
    demand(Object.keys(value).length === value.length, 'Sparse or decorated arrays are not JSON')
    return `[${value.map(canonicalJson).join(',')}]`
  }
  demand(plainObject(value), 'Expected a JSON value')
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
}
const contentDigest = value => createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')

// This validator covers exactly the keywords emitted by schemas.js. The public
// schemas can also be consumed by a standard JSON Schema 2020-12 validator.
const matches = (schema, value) => {
  try { validateShape(schema, value, '$') }
  catch { return false }
  return true
}
const validateShape = (schema, value, path) => {
  if (schema.anyOf) demand(schema.anyOf.some(part => matches(part, value)), `${path}: no matching shape`)
  if (schema.oneOf) demand(schema.oneOf.filter(part => matches(part, value)).length === 1, `${path}: expected one matching shape`)
  if (Object.hasOwn(schema, 'const')) demand(value === schema.const, `${path}: unexpected value`)
  if (schema.enum) demand(schema.enum.includes(value), `${path}: unsupported value`)
  if (schema.type === 'null') demand(value === null, `${path}: expected null`)
  if (schema.type === 'boolean') demand(typeof value === 'boolean', `${path}: expected boolean`)
  if (schema.type === 'integer') {
    demand(Number.isSafeInteger(value), `${path}: expected safe integer`)
    demand(value >= schema.minimum && value <= schema.maximum, `${path}: integer outside limits`)
  }
  if (schema.type === 'string') {
    demand(typeof value === 'string', `${path}: expected string`)
    const length = Array.from(value).length
    if (schema.minLength !== undefined) demand(length >= schema.minLength, `${path}: string too short`)
    if (schema.maxLength !== undefined) demand(length <= schema.maxLength, `${path}: string too long`)
    if (schema.pattern) demand(new RegExp(schema.pattern, 'u').test(value), `${path}: invalid format`)
  }
  if (schema.type === 'array') {
    demand(Array.isArray(value), `${path}: expected array`)
    demand(value.length >= schema.minItems && value.length <= schema.maxItems, `${path}: array outside limits`)
    value.forEach((item, index) => validateShape(schema.items, item, `${path}[${index}]`))
  }
  if (schema.type === 'object') {
    demand(plainObject(value), `${path}: expected object`)
    schema.required.forEach(key => demand(Object.hasOwn(value, key), `${path}.${key}: required`))
    Object.keys(value).forEach(key => {
      demand(Object.hasOwn(schema.properties, key), `${path}.${key}: unknown field`)
      validateShape(schema.properties[key], value[key], `${path}.${key}`)
    })
  }
  return value
}
const validateSequence = value => {
  validateShape(schemas.sequence, value, '$sequence')
  demand(BigInt(value) <= BigInt(DEFAULTS.maxSequence), 'Sequence exceeds signed 64-bit range')
  return value
}
const sameRef = (left, right) => canonicalJson(left) === canonicalJson(right)
const sessionPart = ref => ({ peerId: ref.peerId, workspaceId: ref.workspaceId, sessionId: ref.sessionId })
const sameRunAnchor = (left, right) => left?.sessionId === right?.sessionId && left?.runId === right?.runId
const validateAncestry = (ancestry, target) => {
  demand(ancestry.depth === ancestry.ancestors.length, 'Ancestry depth mismatch')
  demand(new Set(ancestry.ancestors.map(ref => ref.sessionId)).size === ancestry.depth, 'Ancestry cycle')
  demand(!ancestry.ancestors.some(ref => ref.sessionId === target.sessionId), 'Session is its own ancestor')
  if (ancestry.depth === 0) {
    demand(ancestry.parent === null && sameRef(ancestry.root, sessionPart(target)), 'Invalid root ancestry')
  } else {
    demand(sameRef(ancestry.parent, ancestry.ancestors.at(-1)), 'Parent must be final ancestor')
    demand(sameRef(ancestry.root, sessionPart(ancestry.ancestors[0])), 'Root must be first ancestor')
  }
}
const validateBoundary = boundary => {
  if (boundary) validateSequence(boundary.transcriptThrough)
}
const validateResult = result => {
  validateBoundary(result.syncBoundary)
  demand(result.parent === null || result.parent.sessionId !== result.child.sessionId, 'Result parent cannot be child')
}
const requirePrivate = ref => demand(ref?.visibility === 'private', 'Question and answer content must be private')
const validateEnvelope = value => {
  demand(value.owner.peerId === value.target.peerId, 'Target must name the assigned owner', 'wrong_owner')
  demand(value.issuer.sessionId !== null || value.issuer.runId === null, 'Issuer run requires session')
  if (value.protocol.minor === HANDOFF_PROTOCOL.minor) {
    demand(value.origin.sessionId === value.target.sessionId, 'Origin session mismatch', 'id_conflict')
    validateAncestry(value.ancestry, value.origin)
  } else validateAncestry(value.ancestry, value.target)
  validateBoundary(value.syncBoundary)
}
const validateCommandFields = command => {
  validateEnvelope(command)
  demand(command.expiresAt > command.issuedAt, 'Expiry must follow issue time')
  if (command.type === 'spawn') {
    demand(command.expected.epoch === 0 && command.expected.state === 'absent' && command.owner.epoch === 1,
      'Spawn requires absent state, expected epoch 0 and assigned epoch 1')
    demand(command.target.runId === null, 'Spawn target cannot already have a run')
    if (command.origin) demand(sameRef(command.origin, sessionPart(command.target)), 'Spawn origin must match initial assignment')
  } else {
    demand(command.expected.epoch === command.owner.epoch, 'Expected epoch must match addressed owner', 'stale_epoch')
    demand(command.expected.state !== 'absent', 'Only spawn may expect absent state')
  }
  demand(command.type === 'status' || command.expected.state !== null, 'Mutation requires expected state')
  if (['spawn', 'follow_up', 'resume', 'rekickoff'].includes(command.type)) {
    demand(command.payload.runId !== command.target.runId, 'New execution requires a new run ID')
  }
  if (['steer', 'stop', 'answer'].includes(command.type)) demand(command.target.runId !== null, 'Control requires target run')
  if (command.type === 'stop') demand(command.payload.runId === command.target.runId, 'Stop run mismatch')
  if (command.type === 'cancel') {
    const scope = command.payload.scope
    if (scope.kind === 'run') demand(scope.runId === command.target.runId, 'Cancellation run mismatch')
    if (scope.kind === 'session') demand(scope.sessionId === command.target.sessionId, 'Cancellation session mismatch')
  }
  if (command.type === 'answer') requirePrivate(command.payload.answer)
  if (command.type === 'deliver_result') {
    const result = command.payload.result
    validateResult(result)
    const matchesParent = command.protocol.minor === HANDOFF_PROTOCOL.minor
      ? sameRunAnchor(result.parent, command.target)
      : sameRef(result.parent, { ...sessionPart(command.target), runId: command.target.runId })
    demand(result.parent !== null && matchesParent,
      'Delivery target must match original parent run')
    demand(command.payload.continuationRunId !== command.target.runId, 'Continuation requires a new run ID')
    demand(sameRef(command.syncBoundary, result.syncBoundary), 'Delivery must preserve result content boundary')
  }
  if (command.native) demand(['spawn', 'resume', 'rekickoff', 'follow_up'].includes(command.type), 'Native spawn metadata on a non-spawn effect')
}
const validateEventFields = event => {
  validateEnvelope(event)
  validateSequence(event.sequence)
  demand(event.sequence !== '0', 'Event sequence starts at 1')
  demand(event.issuer.peerId === event.owner.peerId, 'Only owner emits aggregate events', 'wrong_owner')
  if (event.native) demand(event.native.eventId === event.id, 'Native event ID must be preserved')
  if (event.type === 'question' && event.payload.content) requirePrivate(event.payload.content)
  if (event.type === 'question' && event.payload.state === 'pending') requirePrivate(event.payload.content)
  if (event.type === 'answer') requirePrivate(event.payload.answer)
  if (event.type === 'completion') {
    validateResult(event.payload)
    demand(sameRef(event.payload.child, { ...sessionPart(event.target), runId: event.target.runId }), 'Completion child mismatch')
    demand(sameRef(event.payload.parent, event.ancestry.parent), 'Completion parent mismatch')
    demand(sameRef(event.syncBoundary, event.payload.syncBoundary), 'Completion must preserve result content boundary')
    demand(event.payload.completedAt <= event.occurredAt, 'Completion cannot precede the result')
  }
  if (event.type === 'parent_delivery') {
    demand(event.protocol.minor === HANDOFF_PROTOCOL.minor
      ? sameRunAnchor(event.payload.parent, event.target)
      : sameRef(event.payload.parent, { ...sessionPart(event.target), runId: event.target.runId }), 'Parent delivery target mismatch')
    demand((event.payload.state === 'delivered') === (event.payload.continuationRunId !== null), 'Only delivered results have a continuation run')
  }
}
const validateOwnershipStateFields = state => {
  demand(state.origin.sessionId === state.sessionId, 'Ownership origin mismatch', 'id_conflict')
  validateAncestry(state.ancestry, state.origin)
  demand((state.current.epoch === 1) === (state.predecessorReleaseSha256 === null), 'Ownership chain predecessor mismatch')
  if (state.current.epoch === 1) demand(state.current.peerId === state.origin.peerId &&
    state.current.workspaceId === state.origin.workspaceId, 'Initial owner must match origin')
  demand(state.phase === 'active' ? state.handoff === null
    : state.handoff !== null && (state.phase === 'released') === (state.handoff.releaseSha256 !== null),
  'Ownership phase and handoff mismatch')
}
const validateOwnershipReleaseFields = release => {
  demand(release.origin.sessionId === release.sessionId, 'Release origin mismatch', 'id_conflict')
  validateAncestry(release.ancestry, release.origin)
  demand(release.from.epoch < Number.MAX_SAFE_INTEGER && release.to.epoch === release.from.epoch + 1,
    'Handoff requires exactly the next owner epoch', 'stale_epoch')
  demand((release.from.epoch === 1) === (release.predecessorReleaseSha256 === null), 'Release chain predecessor mismatch')
  if (release.from.epoch === 1) demand(release.from.peerId === release.origin.peerId &&
    release.from.workspaceId === release.origin.workspaceId, 'Initial releasing owner must match origin')
  demand(release.expectedRevision <= Number.MAX_SAFE_INTEGER - 2, 'Ownership revision exhausted')
  validateSequence(release.finalCursor.sequence)
  demand(release.finalCursor.ownerPeerId === release.from.peerId && release.finalCursor.sessionId === release.sessionId &&
    release.finalCursor.epoch === release.from.epoch, 'Release cursor mismatch')
  demand(release.checkpoint.sourcePeerId === release.from.peerId, 'Checkpoint must come from releasing owner')
  requirePrivate(release.checkpoint)
  demand(release.quiescence.stoppedAt <= release.releasedAt, 'Release precedes quiescence')
}
const validateContract = (name, value) => {
  demand(Object.hasOwn(schemas, name), `Unknown schema: ${name}`)
  const encoded = canonicalJson(value)
  const maxBytes = name === 'replayPage' ? DEFAULTS.maxReplayPageBytes : DEFAULTS.maxEnvelopeBytes
  demand(Buffer.byteLength(encoded, 'utf8') <= maxBytes, 'Contract exceeds byte limit')
  if (['command', 'event', 'receipt', 'cancellationIntent', 'replayRequest', 'replayPage'].includes(name)) {
    demand(value?.protocol?.name === PROTOCOL.name && value.protocol.major === PROTOCOL.major &&
      [PROTOCOL.minor, HANDOFF_PROTOCOL.minor].includes(value.protocol.minor),
      'Unsupported distributed protocol', 'incompatible_version')
  }
  validateShape(schemas[name], value, `$${name}`)
  if (name === 'ownershipState') validateOwnershipStateFields(value)
  if (name === 'ownershipReleaseStatement' || name === 'ownershipRelease') {
    validateOwnershipReleaseFields(name === 'ownershipRelease' ? value.statement : value)
  }
  if (name === 'command') validateCommandFields(value)
  if (name === 'event') validateEventFields(value)
  if (name === 'result') validateResult(value)
  if (name === 'syncBoundary') validateBoundary(value)
  if (name === 'sequence') validateSequence(value)
  if (name === 'receipt' || name === 'cancellationIntent') {
    demand(value.owner.peerId === value.target.peerId, 'Receipt/intent owner mismatch', 'wrong_owner')
  }
  if (name === 'cancellationIntent') {
    demand(value.commandExpiresAt > value.issuedAt, 'Intent command expiry must follow issue time')
    if (value.scope.kind === 'run') demand(value.scope.runId === value.target.runId, 'Intent run mismatch')
    if (value.scope.kind === 'session') demand(value.scope.sessionId === value.target.sessionId, 'Intent session mismatch')
  }
  if (name === 'cursor' || name === 'snapshotRef') validateSequence(name === 'cursor' ? value.sequence : value.cursor.sequence)
  if (name === 'replayRequest') validateSequence(value.afterSequence)
  if (name === 'replayPage') {
    validateSequence(value.after.sequence)
    validateSequence(value.through.sequence)
    const scope = cursor => [cursor.ownerPeerId, cursor.sessionId, cursor.epoch]
    demand(sameRef(scope(value.after), scope(value.through)), 'Replay page changed aggregate')
    let sequence = BigInt(value.after.sequence)
    value.events.forEach(event => {
      validateContract('event', event)
      demand(sameRef(event.protocol, value.protocol), 'Replay page changed protocol', 'incompatible_version')
      demand(sameRef([event.owner.peerId, event.target.sessionId, event.owner.epoch], scope(value.after)), 'Replay event changed aggregate')
      sequence += 1n
      demand(BigInt(event.sequence) === sequence, 'Replay page is not contiguous', 'sequence_gap')
    })
    demand(sequence === BigInt(value.through.sequence), 'Replay through cursor mismatch')
    if (value.next) demand(sameRef(value.next, value.through), 'Next replay request must start after through cursor')
    if (value.snapshot) {
      validateSequence(value.snapshot.cursor.sequence)
      demand(value.events.length === 0 && value.next === null, 'Snapshot recovery cannot also advance replay')
      demand(sameRef(scope(value.snapshot.cursor), scope(value.after)), 'Snapshot changed aggregate')
    }
  }
  return value
}

const createHello = (peerId, issuedAt, { ownershipHandoff = false } = {}) => validateContract('hello', {
  kind: 'hello', peerId, issuedAt,
  versions: [...(ownershipHandoff ? [{ major: HANDOFF_PROTOCOL.major, minor: HANDOFF_PROTOCOL.minor }] : []),
    { major: PROTOCOL.major, minor: PROTOCOL.minor }],
  capabilities: [...CAPABILITIES, ...(ownershipHandoff ? [HANDOFF_CAPABILITY] : [])],
  requiredCapabilities: [...REQUIRED_CAPABILITIES],
})
const negotiate = (local, remote) => {
  validateContract('hello', local)
  validateContract('hello', remote)
  const versions = local.versions.filter(version => remote.versions.some(other => sameRef(version, other)))
    .filter(version => version.major === PROTOCOL.major && [PROTOCOL.minor, HANDOFF_PROTOCOL.minor].includes(version.minor))
    .sort((left, right) => right.minor - left.minor)
  demand(versions.length > 0, 'No supported common protocol version', 'incompatible_version')
  const capabilities = local.capabilities.filter(capability => remote.capabilities.includes(capability))
  demand([...REQUIRED_CAPABILITIES, ...local.requiredCapabilities, ...remote.requiredCapabilities]
    .every(capability => capabilities.includes(capability)), 'Missing required capability', 'missing_capability')
  const version = versions[0]
  if (version.minor === HANDOFF_PROTOCOL.minor) {
    demand(capabilities.includes(HANDOFF_CAPABILITY), 'v1.1 requires ownership handoff capability', 'missing_capability')
  }
  return { protocol: { name: PROTOCOL.name, ...version }, capabilities: [...new Set(capabilities)].sort() }
}
// Invoke at transport ingress/egress and authoritative admission. Shape
// validation alone deliberately does not imply negotiated support or authority.
const requireNegotiatedProtocol = (protocol, negotiated, { transferred = false } = {}) => {
  validateContract('protocol', protocol)
  demand(negotiated && sameRef(protocol, negotiated.protocol), 'Envelope does not match negotiated version', 'incompatible_version')
  demand(Array.isArray(negotiated.capabilities) && REQUIRED_CAPABILITIES.every(value => negotiated.capabilities.includes(value)),
    'Missing base capabilities', 'missing_capability')
  if (transferred || protocol.minor === HANDOFF_PROTOCOL.minor) {
    demand(protocol.minor === HANDOFF_PROTOCOL.minor, 'Transferred sessions cannot downgrade', 'incompatible_version')
    demand(negotiated.capabilities.includes(HANDOFF_CAPABILITY), 'Missing handoff capability', 'missing_capability')
  }
  return protocol
}
const validateHelloTime = (hello, now) => {
  validateContract('hello', hello)
  demand(Number.isSafeInteger(now) && now >= 0, 'Invalid current time')
  demand(hello.issuedAt <= now + DEFAULTS.maxClockSkewMs && now - hello.issuedAt <= DEFAULTS.handshakeMaxAgeMs,
    'Hello outside clock/freshness limits', 'clock_skew')
  return hello
}

// Pure temporal decision for NEW effects only. Callers first authenticate,
// look up the immutable durable receipt, and retain stop/cancel intent.
const commandTimeOutcome = (command, { now, clockOffsetMs }) => {
  validateContract('command', command)
  demand(Number.isSafeInteger(now) && now >= 0 && Number.isFinite(clockOffsetMs), 'Authenticated time context required')
  if (Math.abs(clockOffsetMs) > DEFAULTS.maxClockSkewMs || command.issuedAt > now + DEFAULTS.maxClockSkewMs) {
    return { outcome: 'rejected', reason: 'clock_skew' }
  }
  if (command.expiresAt - command.issuedAt > DEFAULTS.commandTtlMs[command.type]) {
    return { outcome: 'rejected', reason: 'ttl_exceeded' }
  }
  if (now >= command.expiresAt) return { outcome: 'expired', reason: 'deadline_elapsed' }
  return null
}
const aggregateKey = ({ peerId, sessionId, epoch }) => {
  validateContract('uuid', peerId)
  validateContract('uuid', sessionId)
  demand(Number.isSafeInteger(epoch) && epoch > 0, 'Invalid owner epoch')
  return `${peerId}:${sessionId}:${epoch}`
}
const commandKey = command => {
  validateContract('command', command)
  return `${command.issuer.peerId}:${command.id}`
}
const resultDeliveryKey = (result, protocol = PROTOCOL) => {
  validateContract('result', result)
  validateContract('protocol', protocol)
  demand(result.parent !== null, 'Root result has no parent delivery')
  if (protocol.minor === HANDOFF_PROTOCOL.minor) return `${result.parent.sessionId}:${result.parent.runId}:${result.resultId}`
  return `${result.parent.peerId}:${result.parent.sessionId}:${result.parent.runId}:${result.resultId}`
}

module.exports = {
  contractError, canonicalJson, contentDigest, validateContract, validateSequence,
  createHello, negotiate, validateHelloTime, commandTimeOutcome, aggregateKey,
  commandKey, resultDeliveryKey, requireNegotiatedProtocol,
}
