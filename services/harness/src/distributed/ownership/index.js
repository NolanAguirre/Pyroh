const config = require('../../config')
const { bindDistributedSession, bindDistributedRun } = require('../../store/sessionRecord')
const { services } = require('../runtime')
const { PROTOCOL, TERMINAL_OUTCOMES, contractError, validateContract, canonicalJson } = require('../contracts')

const demand = (condition, message, code = 'invalid_contract') => {
  if (!condition) throw contractError(message, code)
}

const fixedOwner = (owner, peerId) => {
  demand(owner?.peerId === peerId, 'Session is not owned by this peer', 'wrong_owner')
  demand(owner.epoch === 1, 'Only fixed epoch-one ownership is supported', 'stale_epoch')
}

// sessionId is the distributed UUID for reads and command execution.
const ownerOf = sessionId => {
  const { storage, peerId } = services()
  const ownership = storage.getOwnership({ sessionId })
  if (!ownership) return null
  return { peerId: ownership.current.peerId, epoch: ownership.current.epoch,
    local: ownership.current.peerId === peerId }
}

const assertLocalOwner = (sessionId, expectedEpoch) => {
  const owner = ownerOf(sessionId)
  demand(owner?.local, 'Session is not bound to this peer', 'wrong_owner')
  demand(owner.epoch === expectedEpoch && owner.epoch === 1, 'Ownership epoch does not match', 'stale_epoch')
  return owner
}

// Only recordOwner accepts native session/run IDs. Its result supplies the
// distributed UUIDs for the other helpers. Binding retries preserve identity.
const recordOwner = ({ sessionId, runId }) => {
  validateContract('localId', sessionId)
  validateContract('localId', runId)
  const { storage, identities, peerId } = services()
  const existing = identities.getSession(sessionId)
  if (existing) {
    fixedOwner(existing.owner, peerId)
    const ownership = storage.getOwnership({ sessionId: existing.ref.sessionId })
    if (ownership) fixedOwner(ownership.current, peerId)
  }
  const options = { owner: { peerId, epoch: 1 }, ownership: storage.identityOwnership }
  const session = bindDistributedSession(sessionId, options, config.writeDir)
  fixedOwner(session.distributedIdentity.owner, peerId)
  const run = bindDistributedRun(sessionId, runId, options, config.writeDir)
  const aggregate = storage.bindAggregate({ localSessionId: sessionId, runId: run.ref.runId })
  // bindAggregate projects canonical ownership into the identity registry.
  // Persist that projection in the native session too, including on recovery.
  bindDistributedSession(sessionId, options, config.writeDir)
  return { sessionId: aggregate.target.sessionId, runId: run.ref.runId,
    owner: assertLocalOwner(aggregate.target.sessionId, 1) }
}

const findCommand = (storage, key) => {
  let after = 0
  do {
    const page = storage.listCommands({ after, limit: 500 })
    const entry = page.items.find(item => item.command.issuer.peerId === key.issuerPeerId && item.command.id === key.commandId)
    if (entry) return entry
    after = page.next
  } while (after !== null)
  throw contractError('Admitted command is unavailable or below its retained floor', 'replay_unavailable')
}

const synchronous = (callback, name) => {
  demand(typeof callback === 'function' && callback.constructor.name !== 'AsyncFunction' &&
    callback.constructor.name !== 'GeneratorFunction' && callback.constructor.name !== 'AsyncGeneratorFunction',
  `${name} must be synchronous`)
}

const validateNative = (storage, identities, command, native) => {
  demand(native && typeof native === 'object', 'Reserved native identities are required')
  validateContract('localId', native.requestId)
  validateContract('localId', native.sessionId)
  if (native.runId !== null) validateContract('localId', native.runId)
  const aggregate = storage.getAggregate(command)
  demand(!aggregate || aggregate.localSessionId === native.sessionId, 'Native session differs from the aggregate', 'id_conflict')
  const session = identities.getSession(native.sessionId)
  if (session) {
    demand(session.ref.sessionId === command.target.sessionId && session.ref.workspaceId === command.target.workspaceId &&
      canonicalJson(session.owner) === canonicalJson(command.owner), 'Native session binding differs from the command', 'id_conflict')
  } else demand(command.type === 'spawn', 'Bind the native session before executing a control', 'stale_state')
  const run = native.runId === null ? null : identities.getRun(native.runId)
  if (run) {
    demand(run.localSessionId === native.sessionId &&
      run.ref.runId === (command.payload.runId || command.target.runId), 'Native run binding differs from the command', 'id_conflict')
  }
}

// effect = { native, kind?, contentReady?, dispatch, readReceipt }
// native may be omitted when the admitted command already supplies it.
// dispatch({ intent, command, authorization }) runs synchronously under the
// existing identity -> storage locks, using intent.native exactly. It must not
// call identity/storage helpers or substitute a new request/run ID. Its return
// value is ignored: a transport acknowledgement is never completion evidence.
// readReceipt({ intent, command }) runs after those locks are released and
// synchronously returns null, or { outcome, reason?, proof, transition?,
// events?, recipients? }. completeEffect independently verifies durable proof.
// Callers retain the ordinary local sessionLock guard around native operations.
// Load this module through distributed/flag.load('ownership'). No caller or
// background recovery is installed here, and services are acquired lazily.
const applyOnce = ({ issuerPeerId, commandId, sessionId }, effect) => {
  validateContract('uuid', issuerPeerId)
  validateContract('uuid', commandId)
  validateContract('uuid', sessionId)
  const { storage, identities, peerId } = services()
  const key = { issuerPeerId, commandId }
  demand(issuerPeerId !== peerId, 'A remote issuer is required', 'untrusted_peer')
  const receipt = storage.getReceipt(key)
  demand(receipt, 'Admitted command is unavailable or below its retained floor', 'replay_unavailable')
  demand(canonicalJson(receipt.protocol) === canonicalJson(PROTOCOL), 'Only protocol 1.0 is supported', 'incompatible_version')
  demand(receipt.target.sessionId === sessionId, 'Command session does not match', 'id_conflict')
  demand(receipt.target.peerId === peerId, 'Command targets another peer', 'wrong_owner')
  fixedOwner(receipt.owner, peerId)
  assertLocalOwner(sessionId, receipt.owner.epoch)
  // This also supports retained terminal receipts after command compaction.
  if (TERMINAL_OUTCOMES.includes(receipt.outcome)) return receipt

  const entry = findCommand(storage, key)
  demand(entry.direction === 'inbound', 'Only admitted inbound commands have local effects', 'invalid_contract')
  const command = entry.command
  demand(['spawn', 'follow_up', 'stop', 'cancel', 'answer'].includes(command.type),
    'This command is outside fixed-owner execution', 'invalid_contract')
  if (TERMINAL_OUTCOMES.includes(entry.receipt.outcome)) return entry.receipt
  if (entry.effectIntent?.state === 'dispatching') return storage.markUncertain(key).receipt
  if (entry.receipt.reason === 'execution_uncertain') return entry.receipt

  demand(effect && typeof effect === 'object', 'A native effect adapter is required')
  synchronous(effect.dispatch, 'Native dispatch')
  synchronous(effect.readReceipt, 'Native receipt reader')
  const native = effect.native || command.native || entry.effectIntent?.native
  validateNative(storage, identities, command, native)
  if (entry.effectIntent) {
    demand(canonicalJson(native) === canonicalJson(entry.effectIntent.native) &&
      (effect.kind === undefined || effect.kind === entry.effectIntent.kind), 'Reserved effect cannot change', 'id_conflict')
  }

  // These APIs acquire identity authorization BEFORE the storage fence.
  // Never wrap them (or completeEffect's authorization settlement) in an
  // outer withOwnershipFence, which would reverse that lock order.
  const reserved = storage.reserveEffect({ ...key, native,
    kind: effect.kind || command.type, contentReady: effect.contentReady === true })
  if (TERMINAL_OUTCOMES.includes(reserved.receipt.outcome)) return reserved.receipt
  if (reserved.intent?.state === 'dispatching') return storage.markUncertain(key).receipt
  demand(reserved.intent?.state === 'reserved', 'Effect is not dispatchable', 'execution_uncertain')

  try {
    // dispatchEffect checks cancellation, expiry, authorization and ownership
    // again, then checkpoints dispatching BEFORE entering the native driver.
    const dispatched = storage.dispatchEffect(key, effect.dispatch)
    if (!dispatched.dispatched) {
      if (dispatched.intent?.state === 'dispatching' && !TERMINAL_OUTCOMES.includes(dispatched.receipt.outcome)) {
        return storage.markUncertain(key).receipt
      }
      return dispatched.receipt
    }
    const completion = effect.readReceipt({ intent: dispatched.intent, command })
    demand(!completion?.then, 'Native receipt reader must return synchronously')
    if (completion === null) return storage.markUncertain(key).receipt
    demand(completion && typeof completion === 'object', 'Durable completion evidence is required', 'execution_uncertain')
    return storage.completeEffect({ ...key, outcome: completion.outcome, reason: completion.reason,
      proof: completion.proof, transition: completion.transition, events: completion.events, recipients: completion.recipients })
  } catch (error) {
    // A failed dispatch/proof read cannot authorize another attempt. On a
    // process crash this same persisted dispatching intent is handled above.
    const current = storage.getReceipt(key)
    if (current && !TERMINAL_OUTCOMES.includes(current.outcome)) {
      const saved = findCommand(storage, key)
      if (saved.effectIntent?.state === 'dispatching') storage.markUncertain(key)
    }
    throw error
  }
}

module.exports = { recordOwner, ownerOf, assertLocalOwner, applyOnce }
