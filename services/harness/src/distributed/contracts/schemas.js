const { freeze, PROTOCOL, HANDOFF_PROTOCOL, STATES, OUTCOMES, REASONS, DEFAULTS } = require('./constants')

const string = (maxLength, minLength = 1) => ({ type: 'string', minLength, maxLength })
const integer = (minimum = 0) => ({ type: 'integer', minimum, maximum: Number.MAX_SAFE_INTEGER })
const choice = values => ({ type: 'string', enum: values })
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] })
const array = (items, maxItems, minItems = 0) => ({ type: 'array', items, minItems, maxItems })
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object', properties, required, additionalProperties: false,
})
const uuid = { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' }
const localId = { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,128}$' }
const sequence = { type: 'string', pattern: '^(0|[1-9][0-9]{0,18})$' }
const digest = { type: 'string', pattern: '^[0-9a-f]{64}$' }
const alias = { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,63}$' }
const baseProtocol = object({ name: { const: PROTOCOL.name }, major: { const: 1 }, minor: { const: 0 } })
const handoffProtocol = object({ name: { const: HANDOFF_PROTOCOL.name }, major: { const: 1 }, minor: { const: 1 } })
const protocol = { oneOf: [baseProtocol, handoffProtocol] }
const version = object({ major: integer(1), minor: integer() })
const sessionRef = object({ peerId: uuid, workspaceId: uuid, sessionId: uuid })
const runRef = object({ ...sessionRef.properties, runId: uuid })
const issuer = object({ ...sessionRef.properties, sessionId: nullable(uuid), runId: nullable(uuid) })
const target = object({ ...sessionRef.properties, workspaceAlias: alias, runId: nullable(uuid) })
const owner = object({ peerId: uuid, epoch: integer(1) })
const ancestry = object({
  root: sessionRef, parent: nullable(runRef),
  ancestors: array(runRef, DEFAULTS.maxAncestryDepth), depth: integer(),
})
const contentRef = object({
  manifestId: uuid, sha256: digest, sourcePeerId: uuid,
  byteLength: { type: 'integer', minimum: 1, maximum: DEFAULTS.maxManifestBytes },
  visibility: choice(['workspace', 'private']),
})
const syncBoundary = object({ manifest: contentRef, transcriptThrough: sequence })
const execution = {
  oneOf: [
    object({ kind: { const: 'turn' }, mode: choice(['run', 'plan', 'resume']) }),
    object({ kind: { const: 'workflow' }, mode: string(256), resume: { type: 'boolean' } }),
  ],
}
const nativeSpawn = object({
  protocol: { const: 'native_spawn_v1' }, requestId: localId,
  sessionId: localId, runId: nullable(localId),
})
const nativeEvent = object({
  protocol: choice(['native_run_lifecycle_v1', 'native_question_lifecycle_v1']),
  eventId: uuid, sessionId: localId, runId: nullable(localId),
  questionId: nullable(localId), sequence: integer(1), type: string(64),
})
const common = {
  protocol, id: uuid, correlationId: uuid, causationId: nullable(uuid),
  issuer, target, owner, ancestry, syncBoundary: nullable(syncBoundary),
}
const envelopeVersions = [
  { ...common, protocol: baseProtocol },
  { ...common, protocol: handoffProtocol, origin: sessionRef },
]
const start = { runId: uuid, execution, input: nullable(contentRef) }
const restart = { ...start, acknowledgeCancellationId: nullable(uuid) }
const cancellationScope = {
  oneOf: [
    object({ kind: { const: 'command' }, commandId: uuid }),
    object({ kind: { const: 'run' }, runId: uuid }),
    object({ kind: { const: 'session' }, sessionId: uuid }),
  ],
}
const result = object({
  resultId: uuid, child: runRef, parent: nullable(runRef),
  status: choice(['completed', 'failed', 'cancelled']),
  content: nullable(contentRef), syncBoundary: nullable(syncBoundary),
  completedAt: integer(), dontReturn: { type: 'boolean' },
})
const commandPayloads = {
  spawn: object({ ...start, dontReturn: { type: 'boolean' } }),
  status: object({}),
  follow_up: object(start),
  resume: object(restart),
  rekickoff: object(restart),
  steer: object({ input: contentRef }),
  stop: object({ runId: uuid }),
  cancel: object({ scope: cancellationScope }),
  answer: object({ questionId: uuid, expectedRevision: integer(1), answer: contentRef }),
  deliver_result: object({ result, continuationRunId: uuid }),
}
const command = {
  oneOf: envelopeVersions.flatMap(envelope => Object.entries(commandPayloads).map(([type, payload]) => object({
    ...envelope, kind: { const: 'command' }, type: { const: type },
    expected: object({ epoch: integer(), state: nullable(choice(STATES)) }),
    issuedAt: integer(), expiresAt: integer(), payload, native: nullable(nativeSpawn),
  }))),
}
const outcome = object({
  commandId: uuid, outcome: choice(OUTCOMES), reason: choice(REASONS),
  at: integer(), effectRunId: nullable(uuid), resultId: nullable(uuid),
})
const eventPayloads = {
  command_outcome: outcome,
  session_state: object({ state: choice(STATES.filter(value => value !== 'absent')), runId: nullable(uuid) }),
  question: object({
    questionId: uuid, revision: integer(1),
    state: choice(['pending', 'answered', 'cancelled', 'expired']),
    content: nullable(contentRef), expiresAt: nullable(integer()),
  }),
  answer: object({ questionId: uuid, revision: integer(1), commandId: uuid, answer: contentRef }),
  completion: result,
  parent_delivery: object({
    resultId: uuid, child: runRef, parent: runRef,
    state: choice(['pending', 'delivered', 'suppressed']),
    continuationRunId: nullable(uuid), reason: choice(REASONS),
  }),
  cancellation: object({ commandId: uuid, scope: cancellationScope, recordedAt: integer() }),
}
const event = {
  oneOf: envelopeVersions.flatMap(envelope => Object.entries(eventPayloads).map(([type, payload]) => object({
    ...envelope, kind: { const: 'event' }, type: { const: type },
    sequence, occurredAt: integer(), payload, native: nullable(nativeEvent),
  }))),
}
const hello = object({
  kind: { const: 'hello' }, peerId: uuid, issuedAt: integer(),
  versions: array(version, 16, 1),
  capabilities: array(string(128), 128), requiredCapabilities: array(string(128), 128),
})
const workspaceMapping = object({
  peerId: uuid, remoteWorkspaceId: uuid, targetAlias: alias,
  localWorkspaceId: { type: 'string', pattern: '^w_[a-zA-Z0-9_]+$' },
  enabled: { type: 'boolean' },
  operations: array(choice(Object.keys(commandPayloads)), Object.keys(commandPayloads).length),
  allowPrivateContent: { type: 'boolean' },
})
const cursor = object({ ownerPeerId: uuid, sessionId: uuid, epoch: integer(1), sequence })
const replayRequest = object({
  protocol, peerId: uuid, workspaceId: uuid, ownerPeerId: uuid, sessionId: uuid,
  epoch: integer(1), afterSequence: sequence,
  limit: { type: 'integer', minimum: 1, maximum: DEFAULTS.maxReplayPageItems },
})
const snapshotRef = object({
  snapshotId: uuid, cursor, content: contentRef, createdAt: integer(),
})
const replayPage = object({
  protocol, after: cursor, through: cursor,
  events: array(event, DEFAULTS.maxReplayPageItems),
  next: nullable(cursor), snapshot: nullable(snapshotRef),
  reason: choice(['none', 'sequence_gap', 'replay_unavailable']),
})
const receipt = object({
  protocol, commandId: uuid, commandSha256: digest,
  issuerPeerId: uuid, target, owner, ...outcome.properties,
  acceptedAt: integer(), updatedAt: integer(),
  nativeRequestId: nullable(localId), nativeRunId: nullable(localId),
})
const cancellationIntent = object({
  protocol, commandId: uuid, commandSha256: digest, issuer, target, owner,
  scope: cancellationScope, issuedAt: integer(), commandExpiresAt: integer(),
  recordedAt: integer(), acknowledgedAt: nullable(integer()),
})

const ownershipLocation = object({ peerId: uuid, workspaceId: uuid, workspaceAlias: alias, epoch: integer(1) })
const ownershipState = object({
  protocol: handoffProtocol, sessionId: uuid, origin: sessionRef, ancestry,
  current: ownershipLocation, phase: choice(['active', 'quiescing', 'released']),
  revision: integer(1), predecessorReleaseSha256: nullable(digest),
  handoff: nullable(object({ handoffId: uuid, releaseSha256: nullable(digest) })),
})
const ownershipQuiescence = object({
  receiptId: uuid, runId: nullable(uuid), stoppedAt: integer(),
  evidenceSha256: digest, unresolvedEffects: { const: 0 },
})
const ownershipReleaseStatement = object({
  protocol: handoffProtocol, kind: { const: 'ownership_release' },
  handoffId: uuid, sessionId: uuid, origin: sessionRef, ancestry,
  from: ownershipLocation, to: ownershipLocation,
  predecessorReleaseSha256: nullable(digest), expectedRevision: integer(1),
  finalCursor: cursor, checkpoint: contentRef, quiescence: ownershipQuiescence,
  releasedAt: integer(),
})
const ownershipAuthentication = object({
  algorithm: { const: 'Ed25519' }, keyId: digest,
  signature: { type: 'string', pattern: '^[0-9a-f]{128}$' },
})
const ownershipRelease = object({ statement: ownershipReleaseStatement, authentication: ownershipAuthentication })
const ownershipAcceptanceStatement = object({
  protocol: handoffProtocol, kind: { const: 'ownership_acceptance' },
  handoffId: uuid, sessionId: uuid, releaseSha256: digest,
  owner: ownershipLocation, checkpointSha256: digest, revision: integer(1), activatedAt: integer(),
})
const ownershipAcceptance = object({ statement: ownershipAcceptanceStatement, authentication: ownershipAuthentication })

// Standard JSON Schema 2020-12, embedded rather than remote references. Pure
// validators add cross-field rules that cannot be expressed by these shapes.
const schemas = freeze(Object.fromEntries(Object.entries({
  uuid, localId, sequence, digest, alias, protocol, sessionRef, runRef, issuer,
  target, owner, ancestry, contentRef, syncBoundary, execution, nativeSpawn,
  nativeEvent, cancellationScope, result, command, outcome, event, hello,
  workspaceMapping, cursor, replayRequest, snapshotRef, replayPage, receipt, cancellationIntent,
  baseProtocol, handoffProtocol, ownershipLocation, ownershipState, ownershipQuiescence,
  ownershipReleaseStatement, ownershipAuthentication, ownershipRelease,
  ownershipAcceptanceStatement, ownershipAcceptance,
}).map(([name, schema]) => [name, {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: `urn:harness:distributed:${name.startsWith('ownership') || name === 'handoffProtocol' ? '1.1' : '1.0'}:${name}`, ...schema,
}])))

module.exports = { schemas, commandPayloads: freeze(commandPayloads), eventPayloads: freeze(eventPayloads) }
