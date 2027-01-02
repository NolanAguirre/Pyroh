const { freeze, PROTOCOL, HANDOFF_PROTOCOL, HANDOFF_CAPABILITY, CAPABILITIES, REQUIRED_CAPABILITIES, DEFAULTS } = require('./constants')
const { contentDigest } = require('./protocol')

// Declarative wire fixtures and expected decisions, not an executable test or
// transport simulation. IDs/timestamps/hashes are fixed illustrative values.
const id = number => `00000000-0000-4000-8000-${number.toString(16).padStart(12, '0')}`
const NOW = 1800000000000
const PARENT = { peerId: id(1), workspaceId: id(2), sessionId: id(3), runId: id(4) }
const CHILD = { peerId: id(5), workspaceId: id(6), sessionId: id(7), runId: id(8) }
const root = { peerId: PARENT.peerId, workspaceId: PARENT.workspaceId, sessionId: PARENT.sessionId }
const ancestry = { root, parent: PARENT, ancestors: [PARENT], depth: 1 }
const manifest = {
  manifestId: id(9), sha256: 'a'.repeat(64), sourcePeerId: PARENT.peerId,
  byteLength: 512, visibility: 'workspace',
}
const privateManifest = { ...manifest, manifestId: id(10), sha256: 'b'.repeat(64), visibility: 'private' }
const resultManifest = { ...manifest, manifestId: id(11), sha256: 'c'.repeat(64), sourcePeerId: CHILD.peerId }
const questionManifest = { ...privateManifest, manifestId: id(12), sha256: 'd'.repeat(64), sourcePeerId: CHILD.peerId }
const boundary = { manifest, transcriptThrough: '12' }
const execution = { kind: 'turn', mode: 'run' }
const command = (type, number, payload, patch = {}) => ({
  protocol: PROTOCOL, kind: 'command', id: id(number), correlationId: id(20), causationId: id(20),
  issuer: PARENT, target: { ...CHILD, workspaceAlias: 'trusted_project' },
  owner: { peerId: CHILD.peerId, epoch: 1 }, ancestry, syncBoundary: null,
  type, expected: { epoch: 1, state: 'executing' }, issuedAt: NOW,
  expiresAt: NOW + DEFAULTS.commandTtlMs[type], payload, native: null, ...patch,
})
const spawn = command('spawn', 20, { runId: CHILD.runId, execution, input: manifest, dontReturn: false }, {
  causationId: null, target: { ...CHILD, workspaceAlias: 'trusted_project', runId: null },
  expected: { epoch: 0, state: 'absent' }, syncBoundary: boundary,
})
const result = {
  resultId: id(40), child: CHILD, parent: PARENT, status: 'completed',
  content: resultManifest,
  syncBoundary: { manifest: resultManifest, transcriptThrough: '25' },
  completedAt: NOW + 1000, dontReturn: false,
}
const parentTarget = { ...PARENT, workspaceAlias: 'origin_project' }
const parentAncestry = { root, parent: null, ancestors: [], depth: 0 }
const deliverResult = command('deliver_result', 29, { result, continuationRunId: id(41) }, {
  issuer: CHILD, target: parentTarget, owner: { peerId: PARENT.peerId, epoch: 1 },
  ancestry: parentAncestry, expected: { epoch: 1, state: 'completed' },
  syncBoundary: result.syncBoundary,
  issuedAt: NOW + 2000, expiresAt: NOW + 2000 + DEFAULTS.commandTtlMs.deliver_result,
})
const commands = {
  spawn,
  status: command('status', 21, {}, { expected: { epoch: 1, state: null } }),
  follow_up: command('follow_up', 22, { runId: id(42), execution, input: manifest }),
  resume: command('resume', 23, {
    runId: id(43), execution: { kind: 'turn', mode: 'resume' }, input: null, acknowledgeCancellationId: null,
  }, { expected: { epoch: 1, state: 'interrupted' } }),
  rekickoff: command('rekickoff', 24, {
    runId: id(44), execution, input: null, acknowledgeCancellationId: id(27),
  }, { expected: { epoch: 1, state: 'cancelled' } }),
  steer: command('steer', 25, { input: privateManifest }),
  stop: command('stop', 26, { runId: CHILD.runId }),
  cancel: command('cancel', 27, { scope: { kind: 'session', sessionId: CHILD.sessionId } }),
  answer: command('answer', 28, { questionId: id(45), expectedRevision: 1, answer: privateManifest }, {
    expected: { epoch: 1, state: 'waiting' },
  }),
  deliver_result: deliverResult,
}
const event = (type, number, sequence, payload, patch = {}) => ({
  protocol: PROTOCOL, kind: 'event', id: id(number), correlationId: spawn.id, causationId: spawn.id,
  issuer: CHILD, target: { ...CHILD, workspaceAlias: 'trusted_project' },
  owner: { peerId: CHILD.peerId, epoch: 1 }, ancestry, syncBoundary: null,
  type, sequence, occurredAt: NOW + 1000, payload, native: null, ...patch,
})
const events = {
  command_outcome: event('command_outcome', 50, '1', {
    commandId: spawn.id, outcome: 'applied', reason: 'none', at: NOW + 1000,
    effectRunId: CHILD.runId, resultId: null,
  }),
  session_state: event('session_state', 51, '2', { state: 'executing', runId: CHILD.runId }),
  question: event('question', 52, '3', {
    questionId: id(45), revision: 1, state: 'pending', content: questionManifest, expiresAt: NOW + 86400000,
  }),
  answer: event('answer', 53, '4', {
    questionId: id(45), revision: 2, commandId: commands.answer.id, answer: privateManifest,
  }, { causationId: commands.answer.id }),
  completion: event('completion', 54, '5', result, { syncBoundary: result.syncBoundary }),
  parent_delivery: event('parent_delivery', 55, '1', {
    resultId: result.resultId, child: CHILD, parent: PARENT,
    state: 'delivered', continuationRunId: id(41), reason: 'none',
  }, {
    issuer: PARENT, target: parentTarget, owner: { peerId: PARENT.peerId, epoch: 1 },
    ancestry: parentAncestry, causationId: deliverResult.id, occurredAt: NOW + 3000,
  }),
  cancellation: event('cancellation', 56, '6', {
    commandId: commands.cancel.id, scope: commands.cancel.payload.scope, recordedAt: NOW + 1000,
  }, { causationId: commands.cancel.id }),
}
const hello = {
  kind: 'hello', peerId: CHILD.peerId, issuedAt: NOW,
  versions: [{ major: 1, minor: 0 }], capabilities: [...CAPABILITIES], requiredCapabilities: [...REQUIRED_CAPABILITIES],
}
const scenarios = [
  {
    name: 'duplicate_spawn_after_lost_reply', command: spawn,
    context: { sameDigestReceipt: { outcome: 'applied', effectRunId: CHILD.runId }, now: spawn.expiresAt + 1 },
    expected: { outcome: 'applied', effectRunId: CHILD.runId, newExecutions: 0, action: 'Return saved receipt before expiry checks' },
  },
  {
    name: 'duplicate_id_different_payload', command: { ...spawn, payload: { ...spawn.payload, dontReturn: true } },
    context: { savedCommand: spawn }, expected: { outcome: 'rejected', reason: 'id_conflict', newExecutions: 0 },
  },
  {
    name: 'stale_owner_epoch', command: commands.steer, context: { ownerEpoch: 2 },
    expected: { outcome: 'rejected', reason: 'stale_epoch', newExecutions: 0 },
  },
  {
    name: 'stale_expected_state', command: commands.steer, context: { state: 'completed', ownerEpoch: 1 },
    expected: { outcome: 'rejected', reason: 'stale_state', newExecutions: 0 },
  },
  {
    name: 'offline_spawn', command: spawn, context: { peerOnline: false, now: NOW + 1000 },
    expected: { outcome: 'pending', reason: 'peer_offline', ownerPeerId: CHILD.peerId, newExecutions: 0 },
  },
  {
    name: 'offline_spawn_after_deadline', command: spawn, context: { now: spawn.expiresAt, clockOffsetMs: 0 },
    expected: { outcome: 'expired', reason: 'deadline_elapsed', newExecutions: 0 },
  },
  {
    name: 'offline_cancel_intent_survives_expiry', command: commands.cancel,
    context: { now: commands.cancel.expiresAt + 1, issuerIntentPersisted: true, peerOnline: false },
    expected: { outcome: 'expired', reason: 'deadline_elapsed', keepCancellationIntent: true, allowOwnerTakeover: false },
  },
  {
    name: 'future_issued_command', command: { ...spawn, issuedAt: NOW + 30001, expiresAt: NOW + 930001 },
    context: { now: NOW, clockOffsetMs: 0 }, expected: { outcome: 'rejected', reason: 'clock_skew' },
  },
  {
    name: 'delayed_delivery_is_not_clock_skew', command: spawn,
    context: { now: NOW + 600000, clockOffsetMs: 0 }, expected: { timeOutcome: null },
  },
  {
    name: 'incompatible_major', hello: { ...hello, versions: [{ major: 2, minor: 0 }] },
    expected: { outcome: 'rejected', reason: 'incompatible_version', localNativeSpawnStillAvailable: true },
  },
  {
    name: 'missing_required_capability', hello: { ...hello, capabilities: CAPABILITIES.filter(value => value !== 'receipts.v1') },
    expected: { outcome: 'rejected', reason: 'missing_capability' },
  },
  {
    name: 'unknown_optional_capability', hello: { ...hello, capabilities: [...CAPABILITIES, 'future.optional.v2'] },
    expected: { protocol: PROTOCOL, capabilities: CAPABILITIES, ignoreUnknownOptionalCapability: true },
  },
  {
    name: 'out_of_order_event', event: events.completion, context: { appliedSequence: '3' },
    expected: { outcome: 'pending', reason: 'sequence_gap', requestAfterSequence: '3', appliedSequence: '3' },
  },
  {
    name: 'duplicate_event', event: events.answer, context: { savedEvent: events.answer, appliedSequence: '4' },
    expected: { action: 'ACK existing durable inbox receipt', newEffects: 0 },
  },
  {
    name: 'content_gate', event: events.completion, context: { manifestMaterialized: false },
    expected: { outcome: 'pending', reason: 'content_pending', resumeParent: false },
  },
  {
    name: 'content_conflict', command: spawn, context: { existingFileDigestDiffers: true },
    expected: { outcome: 'rejected', reason: 'content_conflict', overwrite: false },
  },
  {
    name: 'duplicate_parent_delivery_new_command', command: { ...deliverResult, id: id(70) },
    context: { savedResultId: result.resultId, reservedContinuationRunId: id(41) },
    expected: { outcome: 'applied', continuationRunId: id(41), newContinuations: 0 },
  },
  {
    name: 'parent_busy', command: { ...deliverResult, expected: { epoch: 1, state: 'executing' } },
    context: { parentHasUserInput: true },
    expected: { outcome: 'pending', reason: 'parent_busy', preserveUserInput: true, newContinuations: 0 },
  },
  {
    name: 'dont_return_result', command: { ...deliverResult, payload: { ...deliverResult.payload, result: { ...result, dontReturn: true } } },
    expected: { outcome: 'applied', deliveryState: 'suppressed', reason: 'result_suppressed', newContinuations: 0 },
  },
  {
    name: 'replay_horizon_exceeded', context: { disconnectedForMs: 2678400000, snapshotAvailable: true },
    expected: { action: 'Install authenticated authoritative snapshot with retained receipts and cancellation intents before tail replay', ownerTakeover: false },
  },
]

const origin = { peerId: CHILD.peerId, workspaceId: CHILD.workspaceId, sessionId: CHILD.sessionId }
const from = { peerId: CHILD.peerId, workspaceId: CHILD.workspaceId, workspaceAlias: 'trusted_project', epoch: 1 }
const to = { peerId: id(80), workspaceId: id(81), workspaceAlias: 'handoff_project', epoch: 2 }
const activeOwnership = {
  protocol: HANDOFF_PROTOCOL, sessionId: CHILD.sessionId, origin, ancestry,
  current: from, phase: 'active', revision: 1, predecessorReleaseSha256: null, handoff: null,
}
const quiescingOwnership = { ...activeOwnership, phase: 'quiescing', revision: 2, handoff: { handoffId: id(82), releaseSha256: null } }
// Statements are valid signing inputs. No fake signature is presented as
// authenticated evidence. Consumers supply enrolled keys and durable receipts.
const releaseStatement = {
  protocol: HANDOFF_PROTOCOL, kind: 'ownership_release', handoffId: id(82), sessionId: CHILD.sessionId,
  origin, ancestry, from, to, predecessorReleaseSha256: null, expectedRevision: 2,
  finalCursor: { ownerPeerId: CHILD.peerId, sessionId: CHILD.sessionId, epoch: 1, sequence: '6' },
  checkpoint: { ...privateManifest, manifestId: id(83), sourcePeerId: CHILD.peerId },
  quiescence: { receiptId: id(84), runId: CHILD.runId, stoppedAt: NOW + 2000, evidenceSha256: 'e'.repeat(64), unresolvedEffects: 0 },
  releasedAt: NOW + 3000,
}
const releaseSha256 = contentDigest(releaseStatement)
const releasedOwnership = {
  ...quiescingOwnership, phase: 'released', revision: 3, handoff: { handoffId: id(82), releaseSha256 },
}
const acceptanceStatement = {
  protocol: HANDOFF_PROTOCOL, kind: 'ownership_acceptance', handoffId: id(82), sessionId: CHILD.sessionId,
  releaseSha256, owner: to, checkpointSha256: releaseStatement.checkpoint.sha256, revision: 4, activatedAt: NOW + 4000,
}
const successorOwnership = {
  ...activeOwnership, current: to, revision: 4, predecessorReleaseSha256: releaseSha256,
}
const handoffHello = {
  ...hello, versions: [{ major: 1, minor: 1 }, { major: 1, minor: 0 }],
  capabilities: [...CAPABILITIES, HANDOFF_CAPABILITY], requiredCapabilities: [...REQUIRED_CAPABILITIES],
}
const successorStatus = {
  ...commands.status, protocol: HANDOFF_PROTOCOL, id: id(85), origin,
  target: { peerId: to.peerId, workspaceId: to.workspaceId, workspaceAlias: to.workspaceAlias, sessionId: CHILD.sessionId, runId: CHILD.runId },
  owner: { peerId: to.peerId, epoch: to.epoch }, expected: { epoch: to.epoch, state: null },
}
const ownershipScenarios = [
  {
    name: 'authenticated_release_then_activation', releaseStatement, acceptanceStatement,
    context: { releaseSignatureVerified: true, successorSignatureVerified: true, currentWorkspaceGrants: true,
      quiescenceReceiptDurable: true, unresolvedEffects: 0, checkpointImported: true },
    expected: { phases: ['active', 'quiescing', 'released', 'active'], epochs: [1, 1, 1, 2],
      revisions: [1, 2, 3, 4], newExecutions: 0, successorMayAdmitNewWorkAfterCommit: true },
  },
  {
    name: 'partition_is_not_release', context: { ownerPeerOnline: false, lastSeenAt: NOW - 7776000000, release: null },
    expected: { action: 'Queue expiring commands or report unavailable', owner: from, allowPromotion: false },
  },
  {
    name: 'quiescence_uncertain', context: { phase: 'quiescing', possibleNativeEffect: true, durableResolution: null },
    expected: { outcome: 'pending', reason: 'execution_uncertain', allowRelease: false, allowRedispatch: false },
  },
  {
    name: 'release_ack_lost_old_owner_reboots', context: { ownership: releasedOwnership, successorReachable: false },
    expected: { allowOldOwnerRestart: false, allowRollback: false, action: 'Replay identical signed release to its named successor' },
  },
  {
    name: 'duplicate_handoff_after_later_transfer', context: { savedIdenticalReleaseAndAcceptance: true, currentEpoch: 3 },
    expected: { outcome: 'applied', newEffects: 0, currentEpoch: 3, action: 'Return original receipt without applying historical ownership' },
  },
  {
    name: 'handoff_id_reused_for_another_successor', context: { savedReleaseStatement: releaseStatement },
    releaseStatement: { ...releaseStatement, to: { ...to, peerId: id(86) } },
    expected: { outcome: 'rejected', reason: 'id_conflict', newEffects: 0 },
  },
  {
    name: 'epoch_jump_without_chain', releaseStatement: { ...releaseStatement, to: { ...to, epoch: 3 } },
    expected: { outcome: 'rejected', reason: 'stale_epoch', newEffects: 0 },
  },
  {
    name: 'unsigned_release_or_unpinned_key', releaseStatement,
    context: { authenticatedTransport: true, trustedReleaseSignature: false },
    expected: { outcome: 'rejected', reason: 'untrusted_peer', allowActivation: false },
  },
  {
    name: 'release_recipient_mapping_revoked', releaseStatement,
    context: { releaseSignatureVerified: true, currentWorkspaceGrants: false },
    expected: { outcome: 'rejected', reason: 'workspace_denied', allowActivation: false, allowOldOwnerRestart: false },
  },
  {
    name: 'old_owner_authoritative_write_after_handoff', context: { ownership: successorOwnership, writer: from },
    expected: { outcome: 'rejected', reason: 'stale_epoch', newEffects: 0 },
  },
  {
    name: 'old_owner_write_before_successor_ack', context: { ownership: releasedOwnership, writer: from },
    expected: { outcome: 'rejected', reason: 'owner_busy', newEffects: 0 },
  },
  {
    name: 'handoff_capability_missing', context: { negotiated: { protocol: PROTOCOL, capabilities: CAPABILITIES } },
    expected: { outcome: 'rejected', reason: 'incompatible_version', allowTransfer: false, ordinaryV10StillAvailable: true },
  },
  {
    name: 'transferred_session_cannot_downgrade', context: { ownership: successorOwnership, protocol: PROTOCOL },
    expected: { outcome: 'rejected', reason: 'incompatible_version', newEffects: 0 },
  },
  {
    name: 'checkpoint_missing_or_incomplete', releaseStatement, context: { checkpointImported: false },
    expected: { outcome: 'pending', reason: 'content_pending', allowActivation: false, allowLaunch: false },
  },
  {
    name: 'cancellation_survives_handoff', context: { ownership: successorOwnership, importedSessionCancellationId: commands.cancel.id },
    expected: { allowAutomaticResume: false, requireAcknowledgeCancellationId: commands.cancel.id, mutateOldIntent: false },
  },
  {
    name: 'parent_delivery_after_parent_transfer', result,
    context: { legacyDeliveryKeyAlreadyApplied: true, newParentOwnerEpoch: 2 },
    expected: { outcome: 'applied', newContinuations: 0, action: 'Resolve parent session/run anchor and consult migrated legacy delivery key' },
  },
]

const EXAMPLES = freeze({
  now: NOW, parent: PARENT, child: CHILD, manifest, privateManifest, commands, events, result, hello, scenarios,
  ownership: { activeOwnership, quiescingOwnership, releaseStatement, releasedOwnership, acceptanceStatement,
    successorOwnership, hello: handoffHello, successorStatus, scenarios: ownershipScenarios },
})

module.exports = { EXAMPLES }
