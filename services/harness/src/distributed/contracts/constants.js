const freeze = value => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}

const PROTOCOL = freeze({ name: 'harness.distributed', major: 1, minor: 0 })
const REQUIRED_CAPABILITIES = freeze([
  'lifecycle.v1', 'ownership.v1', 'receipts.v1', 'replay.v1',
  'content_manifest.v1', 'rest_sync.v1', 'private_questions.v1', 'parent_delivery.v1',
])
const WATCHER_ACCESS_CAPABILITY = 'spawn_file_watcher_access.v1'
const CAPABILITIES = freeze([...REQUIRED_CAPABILITIES, WATCHER_ACCESS_CAPABILITY])
// Opt in only after identity, storage, transport and runtime implement the
// release protocol. Merely importing these contracts must not advertise it.
const HANDOFF_PROTOCOL = freeze({ ...PROTOCOL, minor: 1 })
const HANDOFF_CAPABILITY = 'ownership_handoff.v1'
const HANDOFF_DEFAULTS = freeze({
  epochStep: 1,
  signatureAlgorithm: 'Ed25519',
  signatureDomain: 'harness.distributed.ownership:1.1',
  releaseExpiryMs: null,
  evidenceRetentionMs: null,
})
// Required downstream APIs, not implementations or a parallel ownership store.
const OWNERSHIP_CONSUMER_APIS = freeze({
  identity: {
    projectOwnership: {
      input: '{ committedState: ownershipState, localSessionId, localWorkspaceId }',
      output: 'Existing session binding with ref/owner projected from committedState.current and ownershipRevision = committedState.revision',
      rule: 'Consume storage commit evidence internally, never trust a caller-provided larger revision. Preserve UUID/origin/ancestry/history. Permit nonlocal-owner replicas and reject rollback. Repair projection lag from storage before use, never fence through the projection.',
    },
    authorizeOwnershipHandoff: {
      input: '{ auth, sessionId, from: ownershipLocation, to: ownershipLocation }',
      output: '{ action: "ownership_handoff", sessionId, from, to }',
      rule: 'Authenticate the direct sender and recheck explicit grants for both workspace endpoints and enrolled signing keys at commit. This authorization context is local-only, never accepted from a wire payload.',
    },
  },
  storage: {
    getOwnership: { input: '{ sessionId }', output: 'ownershipState | null', rule: 'Read the single canonical session record, not an epoch-keyed aggregate chosen by a caller.' },
    beginOwnershipRelease: {
      input: '{ sessionId, expectedOwner: owner, expectedRevision, handoffId }', output: 'ownershipState with phase quiescing',
      rule: 'Require current local authorization, compare-and-swap the active owner/ownership revision, close admission and native dispatch, and persist the pending handoff ID atomically. Identical retries return the same phase without another revision increment. Ownership revision changes only for ownership transitions, separately from aggregate/application revision.',
    },
    releaseOwnership: {
      input: '{ release: ownershipRelease }', output: '{ ownership: ownershipState, release: ownershipRelease }',
      rule: 'Under current authorization and storage fence, verify local durable quiescence receipt/evidence, zero unresolved effects, final cursor and checkpoint against the signed statement. Atomically freeze old authority, store immutable release/receipt/outbox and reject competing handoffs. Never accept evidence assertions from an ordinary caller as proof of native quiescence.',
    },
    activateOwnership: {
      input: '{ release: ownershipRelease, acceptance: ownershipAcceptance }',
      output: '{ ownership: ownershipState, acceptance: ownershipAcceptance }',
      rule: 'Only to.peerId may activate. Authenticate/verify chain and signatures, authorize mappings and verify fully imported checkpoint/content. Atomically consume release, install owner plus receipts/cancellation/delivery/native mappings, and save acceptance/outbox before any launch. Return saved receipt for an identical retry. Imported released state is a replica until this transaction commits.',
    },
    withOwnershipFence: {
      input: '{ sessionId, owner, workspaceId, protocol }, synchronousCommit', output: 'synchronousCommit result',
      rule: 'Read canonical ownership and validateOwnershipFence under the same transaction as every admitted effect or authoritative write. Recheck before native dispatch while serializing against quiescing. Quiescing reconciliation may only finish recorded in-flight effects. Neither callback completion nor a stale read grants later dispatch authority.',
    },
  },
  runtime: {
    handoff: 'Call beginOwnershipRelease, drain dispatchers and stop/join the runner, durably reconcile effects, then releaseOwnership. Use sessionLock in addition to storage fencing. Receive/activate explicitly on the named successor. Handoff never launches or redispatches uncertain work by itself.',
    transport: 'Carry ownershipRelease/ownershipAcceptance on a dedicated authenticated direct-peer exchange/replay path. Gate v1.1 lifecycle traffic with requireNegotiatedProtocol and authoritative transferred-session state. Keep existing command/event subjects and v1.0 defaults. Do not advertise capability until all consumers implement these obligations.',
  },
})
const COMMAND_TYPES = freeze([
  'spawn', 'status', 'follow_up', 'resume', 'rekickoff', 'steer',
  'stop', 'cancel', 'answer', 'deliver_result',
])
const EVENT_TYPES = freeze([
  'command_outcome', 'session_state', 'question', 'answer', 'completion',
  'parent_delivery', 'cancellation',
])
const OUTCOMES = freeze(['accepted', 'pending', 'executing', 'applied', 'rejected', 'expired', 'cancelled'])
const TERMINAL_OUTCOMES = freeze(['applied', 'rejected', 'expired', 'cancelled'])
const OUTCOME_TRANSITIONS = freeze({
  accepted: ['pending', 'executing', 'applied', 'rejected', 'expired', 'cancelled'],
  pending: ['executing', 'applied', 'rejected', 'expired', 'cancelled'],
  executing: ['applied', 'rejected', 'cancelled', 'pending'],
  applied: [], rejected: [], expired: [], cancelled: [],
})
const STATES = freeze(['absent', 'idle', 'queued', 'executing', 'waiting', 'completed', 'failed', 'interrupted', 'cancelled'])
const REASONS = freeze([
  'none', 'peer_offline', 'content_pending', 'sequence_gap', 'owner_busy', 'parent_busy',
  'clock_skew', 'deadline_elapsed', 'ttl_exceeded', 'stale_epoch', 'stale_state',
  'wrong_owner', 'untrusted_peer', 'workspace_denied', 'incompatible_version',
  'missing_capability', 'id_conflict', 'cancel_intent', 'content_conflict',
  'content_invalid', 'question_closed', 'result_suppressed', 'replay_unavailable',
  'invalid_contract', 'execution_uncertain', 'native_failure',
])

const DEFAULTS = freeze({
  commandTtlMs: {
    spawn: 900000, status: 30000, follow_up: 900000, resume: 900000,
    rekickoff: 900000, steer: 120000, stop: 604800000, cancel: 604800000,
    answer: 86400000, deliver_result: 604800000,
  },
  maxClockSkewMs: 30000,
  handshakeMaxAgeMs: 60000,
  replayRetentionMs: 2592000000,
  terminalReceiptRetentionMs: 7776000000,
  snapshotRetentionMs: 7776000000,
  orphanContentRetentionMs: 604800000,
  jetStreamDuplicateWindowMs: 120000,
  jetStreamAckWaitMs: 30000,
  retryMinMs: 1000,
  retryMaxMs: 60000,
  maxEnvelopeBytes: 262144,
  maxManifestBytes: 4194304,
  maxManifestEntries: 10000,
  chunkBytes: 1048576,
  maxChunksPerFile: 10240,
  maxFileBytes: 10737418240,
  maxTransferBytes: 21474836480,
  maxConcurrentChunks: 4,
  maxReplayPageItems: 500,
  maxReplayPageBytes: 4194304,
  maxAncestryDepth: 64,
  maxSequence: '9223372036854775807',
})

// Normative rules for downstream implementations. These are contract data, not
// transport configuration or an implementation of storage/runtime effects.
const RULES = freeze({
  topology: {
    broker: 'Each installation owns a persistent local JetStream. No shared always-online broker or transitive peer forwarding.',
    peers: 'Only explicitly trusted peers exchange directly. Reconnect uses authenticated REST replay and content sync.',
    workspaces: 'An enabled mapping binds remote issuer peer + remote issuer workspace UUID + target alias to a local w_* ID. Resolve that local ID to its stable UUID and require target.workspaceId to match. No implicit mapping or source absolute path.',
    authorization: 'Authenticate the transport peer, bind issuer.peerId to it, and authorize workspace plus operation on every request, replay and content read. UUIDs and manifests grant no access.',
  },
  identity: {
    distributed: 'Peer/workspace/session/run/command/event/result/question/manifest IDs are immutable lowercase RFC 4122 UUIDs. New IDs use UUID v4, persisted before sending.',
    local: 'Keep existing w_*, s_*, r_* and native question/result/request IDs. Persist a bijection from (origin peer, entity kind, local ID) to UUID. Never rename local records or derive identity from a path.',
    retry: 'Reuse command/event/result IDs and immutable payloads after uncertain delivery. Same ID with a different canonical SHA-256 digest is id_conflict, never an overwrite.',
    aggregate: 'The session UUID is the aggregate ID. Event sequence is a decimal string, starts at 1 per (owner peer, session UUID, epoch), and is allocated atomically with state/outbox commit. Never use broker sequence as aggregate sequence.',
    correlation: 'Root command ID starts correlationId. Preserve correlationId along the chain. causationId is the immediate command/event ID, null only at an initiating request.',
    ancestry: 'root is the original session ref. ancestors run root-to-parent, parent equals the final ancestor, depth equals ancestors.length. No cycles. Spawn fixes ancestry for the session lifetime.',
  },
  ownership: {
    assignment: 'Spawn expects epoch 0 and absent state. Its named target is the assigned owner at epoch 1. All other commands expect the current epoch and exact state (status may use null state).',
    partition: 'Owner remains assigned through partitions. Offline is reachability, never a new session state or authority to execute elsewhere. No timeout takeover.',
    fencing: 'Check owner epoch, expected state and target run under the authoritative transaction/lock at first effect admission. Recheck epoch and cancellation before dispatch of a reserved effect. Old epochs are rejected. A larger epoch is not proof of authority.',
    changes: 'Release-based cross-peer handoff is supported by negotiated v1.1 plus ownership_handoff.v1. The old owner must quiesce and durably release before the named successor may activate. Same-peer recovery uses the same release and fencing requirements. No silence, timeout, lease expiry or larger epoch grants authority. Ambiguous execution remains pending/execution_uncertain without redispatch.',
    run: 'target.runId identifies the controlled/current run. Spawn/follow_up/resume/rekickoff payload.runId reserves the new run once. Only one executing run per session.',
  },
  handoff: {
    authority: 'Storage owns one authoritative ownershipState per session UUID, shared by launch/control admission, state/result/event writes and effect reservations. Identity records are revisioned projections of that state, never a second ownership ledger. Replica observations and signed history cannot independently authorize local execution.',
    phases: 'active -> quiescing closes admission and dispatch under the storage fence. Quiescing permits only completion/reconciliation writes for already admitted effects, checked under that same fence. Drain all dispatchers and stop/join the runner. Commit released plus immutable ownershipRelease and staged delivery atomically. Released is irrevocable and forbids every new authoritative effect/write at the old epoch, even after reboot or lost ACK. Only the named successor can commit active at exactly old epoch + 1.',
    evidence: 'ownershipRelease.statement binds handoffId, session UUID, immutable origin/ancestry, from/to peer+workspace+alias+epoch, predecessor release digest, quiescing ownership revision, final cursor, checkpoint manifest, durable quiescence receipt and release time. Quiescence records the last run (null only if none), native stop/join evidence digest and zero unresolved effects. A PID, boot ID, timeout or unsigned assertion alone is not evidence of quiescence. Refuse release while any possible effect is unresolved.',
    authentication: 'Ed25519 signs ownershipSigningPayload: canonical UTF-8 JSON of domain, keyId and statement. keyId is a SHA-256 digest of the trusted public key SPKI DER. Pin peer signing keys through explicit authenticated enrollment, never from the message itself. Both release and activation require current peer trust and explicit handoff workspace authorization. TLS/bearer authentication alone does not replace durable signed release evidence. Retain historical trusted keys and evidence for audit without restoring revoked authority.',
    checkpoint: 'Before signing, persist an immutable final checkpoint manifest at finalCursor containing application state, origin/ancestry, identity mappings, command digests/receipts, launch/effect reservations, pending work, cancellation intents and active cancellation gates, result/delivery keys and native import mappings. It excludes the release itself to avoid a hash cycle. Quiescence requires unresolved effects = 0. Import all records and materialize authorized content before successor activation. Never turn an executing/uncertain receipt into a new effect. Previously admitted queued work retains its reservations and cancellation gates across epochs.',
    commit: 'The old storage transaction compare-and-swaps the exact quiescing state at expectedRevision, freezes finalCursor/checkpoint and writes released at revision + 1. The successor atomically imports that checkpoint, consumes the release digest once, installs the same session at to/active with epoch + 1 and revision + 2, and stores its signed ownershipAcceptance/outbox. No launch before that commit. This is a release/activate protocol across two local stores, not a distributed atomic transaction. Failure after release leaves the session unavailable until the named successor completes.',
    replay: 'Keep separate release and acceptance receipt namespaces, each keyed by sessionId:handoffId. releaseSha256 is the canonical SHA-256 of the release statement, excluding its authentication wrapper. Preserve the full signed record byte-for-byte on retries. Identical retries return the original durable receipt with zero new effects, before time checks. Changed content for an existing ID or another successor for a released epoch is id_conflict. Release does not expire and cannot be revoked, redirected or undone after commit. Timestamps are audit data, not leases or cross-peer commit ordering. Retain release/acceptance chains, consumed IDs and old-owner tombstones without age expiry. Trust revocation blocks new activation, never reactivates the old owner.',
    chain: 'Bootstrap epoch 1 from the durable spawn assignment. Each release names that current assignment and predecessorReleaseSha256 (null at epoch 1). Verify the contiguous authenticated release/acceptance chain before updating a replica or accepting a later epoch. A new receiver must import this chain from a trusted assignment, not treat an unknown session or a larger epoch as authority. Delayed old releases may return saved receipts but never roll current ownership back.',
    identity: 'Session/run UUIDs, origin refs, historical run refs, ancestry, command IDs/digests and result payloads stay immutable. v1.1 command/event origin is the immutable sessionRef and target is the current routing location. Validate origin and ancestry against authoritative storage at admission. New owner workspace UUID may differ only through an explicit authorized mapping. Identity reassignment projects committed ownership and creates local mappings without rewriting original records.',
    routing: 'For v1.1 deliver_result, compare the immutable parent session/run anchor, then resolve its current owner through the ownership chain and authorized mapping. Preserve the original result, ancestry and cancellation intent. Reissue stale commands with new IDs/current expectations, never mutate existing envelopes. v1.1 parent-delivery keys use session UUID + run UUID + result UUID across owner peers. Migrate/consult legacy peer-prefixed keys atomically so a handoff cannot duplicate parent continuation.',
    cancellation: 'Old-epoch intents remain immutable and never authorize fresh stop effects at a new epoch. The imported checkpoint preserves their applied suppression and session cancellation state as durable gates. A new run must satisfy those gates, including explicit acknowledgement of session cancellation. Handoff itself neither clears cancellation nor launches a run.',
    fencing: 'Use validateOwnershipFence inside the same authoritative transaction/lock as every reservation, dispatch checkpoint, control application, event/state/result write and native receipt import. The pure helper is not a lock or permission token. Quiescing reconciliation is a separate restricted storage path. Retain sessionLock boot/process checks as additional local protection. No separate ledger or stale identity snapshot can bypass this fence.',
    compatibility: 'v1.0 envelopes/defaults and native VERSION=1 are unchanged. createHello defaults to v1.0. Explicit ownershipHandoff opt-in advertises v1.1 and ownership_handoff.v1 only when all consumers are ready. Transferred sessions require v1.1 for new lifecycle admission and cannot downgrade to v1.0. Keep historical v1.0 commands/events/receipts unchanged inside checkpoints and authenticated read-only archive retrieval, including duplicate receipt lookup, never redispatch them as fresh commands. Negotiate the archive version separately and never infer execution authority from archive access. Ownership records travel on an authenticated handoff/replay path, not as an invented lifecycle command/event on existing broker subjects.',
  },
  commands: {
    accepted: 'Issuer has durably recorded the command and outbox. This is not owner acceptance or execution.',
    pending: 'Accepted work waits for peer, content, sequence or an existing execution. A pending receipt is not permission to dispatch twice.',
    executing: 'Owner has durably claimed the effect and reserved its native receipt/run before dispatch.',
    applied: 'The command effect and receipt committed. Spawn applied means launch established, not run completed. Status applied is an owner snapshot.',
    queuedInput: 'follow_up may apply by durably reserving its input and new run in the native queue, preserving user-input ordering. This is its first effect, so later native dispatch reuses that reservation without re-admitting the command against its old expected state or expiry.',
    rejected: 'Permanent policy, state, identity or compatibility failure. No effect. Retry with corrected expectations requires a new command ID.',
    expired: 'No new effect may start at or after expiresAt. Expiry does not undo an applied effect or cancel an executing run.',
    cancelled: 'A durable cancellation intent suppressed unstarted work or an owner confirmed its stop. Offline stop remains pending, not cancelled.',
    deadline: 'TTLs are both defaults and per-type maxima. Check expiry at ingress and immediately before the first effect. Replay an existing durable receipt before temporal checks. Never turn an executing receipt into expired just because time passed.',
    skew: 'Reject issuedAt more than 30s ahead of receiver time or authenticated clock offset over 30s. Old issuedAt within TTL is offline delivery, not clock skew. Replayed events have no command TTL.',
    cancel: 'Persist stop/cancel intent at issuer submission and owner receipt. It survives transport expiry, reconnect, restarts and event compaction. Reconcile intent before starting targeted work. Expired commands report expired but cannot erase existing intent.',
    cancelScope: 'stop targets one run. cancel targets a command, run or session explicitly. Session cancellation also suppresses child result auto-resumption. Never broaden run cancellation to future runs.',
    cancelReplay: 'Exchange retained cancellationIntent records during authenticated reconnect even when their original command expired. They fence unstarted targeted work in the recorded epoch. They do not authorize a fresh stop effect on a live worker after expiry. That requires a new command with fresh time/state/epoch expectations. Never reinterpret an intent for another epoch or scope.',
    restart: 'resume and rekickoff allocate one new run. Native provider resume/re-kickoff policy remains authoritative. Restart from cancelled requires acknowledgeCancellationId naming the current session cancellation command. Clear it atomically with the new run, never on receipt alone.',
    question: 'Questions are owner events. answer targets an open question and expected revision. Exactly one answer effect wins. Questions and answers carry private manifest refs, never private text in lifecycle envelopes.',
    completion: 'Owner commits one immutable result per terminal run, keyed by resultId. Completion includes its required content boundary. Transport ACK never means parent delivery.',
    parent: 'deliver_result targets the parent owner and original parent run. Its resultId is the durable effect key even across replacement command IDs. Reserve one continuation run/receipt before launch, reuse after crash, serialize with user input, and defer while parent busy. dontReturn or cancelled parent produces suppressed delivery without a continuation.',
    parentRetry: 'A pending result remains in the durable result ledger even if its delivery command expires or becomes stale. Reissue a fresh delivery command with current expectations and the same resultId/reserved continuation ID. An applied suppressed delivery is terminal and never later resumes the parent.',
    targetRun: 'For ordinary controls target.runId must match the current run at admission. For deliver_result it is the original parent run anchor, not necessarily the latest run. Session-scoped cancel may use null. Ancestry on delivery is the parent target ancestry, while payload.result carries child ancestry linkage.',
  },
  durability: {
    acknowledgement: 'ACK only after durable inbox/receipt commit. Atomically commit state, receipt and staged outbox before publish. At-least-once delivery requires durable idempotent effects, not an in-memory set or broker dedup alone.',
    transitions: 'Use OUTCOME_TRANSITIONS. Direct applied is allowed for status, durable queued input or result suppression. executing -> pending is only explicit execution_uncertain recovery without redispatch. Once any native effect may have happened, do not mark rejected without evidence of no effect. Terminal receipts are immutable.',
    replay: 'Retain events for at least 30 days. Page by owner/session/epoch/sequence, with inclusive throughSequence and exclusive afterSequence. Apply only contiguous events. Buffer gaps and request replay, never advance a cursor over a gap.',
    compact: 'Keep terminal command receipts at least 90 days after termination and until all configured authorized recipients ACK. Keep pending commands, cancellation intents, ownership, identity mappings, result and parent-delivery effect keys until explicit safe deletion, with no age-based expiry.',
    snapshots: 'Retain snapshots at least 90 days and the latest authoritative snapshot until replaced. Beyond replay horizon send snapshot plus retained receipts/intents/result keys, authenticated and hash checked. Snapshot install never overwrites a newer owner epoch or local unacknowledged effects.',
    unavailable: 'If neither replay nor an authoritative snapshot is available, report replay_unavailable and require explicit recovery. Never invent missing history or silently reset a cursor.',
    capacity: 'Retention is a minimum safety horizon, not permission to drop pending work under pressure. Backpressure new work if durable capacity is exhausted. Expired delivery commands may be replaced while preserving resultId/cancellation intent and effect dedup keys.',
    legacy: 'Import staged outbox only when its native record/receipt proves commit. Preserve original eventId and native receipt, assign aggregate sequence once in a durable mapping. Native per-run/question sequence is not the distributed aggregate sequence. Never dual-dispatch legacy and distributed paths.',
  },
  content: {
    manifest: 'Envelopes contain manifest UUID/hash/size/source/visibility refs only. Card 06 owns entry and materialization schemas within these limits. Manifest entries use normalized relative paths, byte sizes and SHA-256 hashes, never source-machine absolute paths.',
    integrity: 'REST sync authenticates peer and workspace for every manifest/chunk/status/finalize operation. Verify chunk and complete-file SHA-256. Reject traversal, symlinks escaping the root, duplicate normalized paths and size/hash mismatches.',
    chunks: 'Chunks have zero-based indexes and fixed 1 MiB size except the final chunk. Maximum 10240 chunks/10 GiB per file, 20 GiB per transfer, four concurrent chunks. Manifests are at most 4 MiB and 10000 entries. Empty files have zero chunks and the SHA-256 of empty bytes.',
    overwrite: 'Finalize only into the explicitly mapped workspace. Existing differing content is content_conflict and needs an explicit resolution, never silent overwrite.',
    boundary: 'syncBoundary names the required manifest and transcript sequence through which all content must be durable before applying dependent lifecycle effects. Null means no content dependency. Card 07 owns transcript composition.',
    referencedContent: 'All payload content refs must also be authorized, hash checked and materialized before their consuming effect, even if syncBoundary is null. A non-null boundary adds a transcript/content checkpoint, not an exemption for other refs.',
    privacy: 'private refs require origin-authorized recipient access in addition to workspace trust. Never put question bodies, answers, credentials, prompts or transcripts in broker metadata. Hashes/IDs do not authorize content access.',
    retention: 'Unreferenced incomplete transfers may be collected after 7 days. Retain referenced content while required by pending work, replay, snapshots or undelivered results.',
  },
  compatibility: {
    negotiation: 'Exchange authenticated hello offers before remote work. Choose highest common explicitly offered major/minor and intersect capabilities. Both peers required capabilities must be satisfied. v1 requires all base capabilities.',
    wire: 'v1.0 is strict: unknown fields, commands or event types reject invalid_contract. v1.1 is a separate opt-in shape adding origin to command/event envelopes for release-based routing. Existing v1.0 shapes and meanings are unchanged. New behavior requires its negotiated version and capability. Breaking existing-version fields requires a major version. Never silently downgrade a command or transferred session.',
    legacy: 'Native spawn VERSION=1 is a separate local-only protocol, not distributed v1. Missing distributed capabilities rejects remote work. Keep native local execution unchanged and adapt only after identity mapping/ownership/receipts exist.',
  },
})

module.exports = {
  freeze, PROTOCOL, CAPABILITIES, REQUIRED_CAPABILITIES, WATCHER_ACCESS_CAPABILITY, COMMAND_TYPES, EVENT_TYPES,
  OUTCOMES, TERMINAL_OUTCOMES, OUTCOME_TRANSITIONS, STATES, REASONS, DEFAULTS, RULES,
  HANDOFF_PROTOCOL, HANDOFF_CAPABILITY, HANDOFF_DEFAULTS, OWNERSHIP_CONSUMER_APIS,
}
