const { validateContract, validateOwnershipFence, quiescingOwnershipState,
  releasedOwnershipState, activatedOwnershipState, verifyOwnershipSignature,
  ownershipReplayOutcome, ownershipRecordKey, ownershipStatementDigest, contentDigest } = require('../contracts')
const { demand, copy, same, keyOf, page } = require('./state')
const { initialOwnership } = require('./fence')
const { assertDrained, makeOwnershipCheckpoint, validateOwnershipCheckpoint, mergeOwnershipCheckpoint } = require('./ownershipCheckpoint')

const call = (adapter, args, name) => {
  demand(typeof adapter === 'function' && adapter.constructor.name !== 'AsyncFunction', `${name} requires a synchronous trusted adapter`, 'owner_busy')
  const result = adapter(copy(args))
  demand(!result?.then, `${name} must return synchronously`)
  return result
}
const ownerOf = ownership => ({ peerId: ownership.current.peerId, epoch: ownership.current.epoch })

const createOwnership = ({ transaction, fencedTransaction, assertOutsideTransaction, identities, peerId }, adapters = {}) => {
  const getOwnership = ({ sessionId }) => {
    validateContract('uuid', sessionId)
    return transaction(state => state.ownership[sessionId] || null)
  }
  const withCommittedOwnership = ({ sessionId }, consume) => {
    // Never expose the uncommitted working copy through an identity projection.
    assertOutsideTransaction()
    validateContract('uuid', sessionId)
    demand(typeof consume === 'function' && consume.constructor.name !== 'AsyncFunction', 'A synchronous ownership consumer is required')
    return transaction(state => consume(copy(state.ownership[sessionId] || null)))
  }
  const withOwnershipFence = (request, commit) => {
    const expected = copy(request)
    const check = state => {
      demand(expected.owner.peerId === peerId, 'A replica cannot execute', 'wrong_owner')
      const ownership = state.ownership[expected.sessionId]
      demand(ownership, 'Canonical ownership is not initialized', 'stale_state')
      validateOwnershipFence(ownership, expected)
    }
    return fencedTransaction(check, commit)
  }
  // Identity projection is repairable after the storage commit. Never project
  // while holding storage, or use a successful projection as an execution permit.
  const projectCommittedOwnership = ({ sessionId }) => {
    const saved = transaction(state => ({ committedState: state.ownership[sessionId], ...state.ownershipBindings[sessionId] }))
    demand(saved.committedState && saved.localSessionId && saved.localWorkspaceId, 'Local ownership projection mapping is missing', 'workspace_denied')
    return identities.projectOwnership(saved)
  }
  const projectAfter = result => {
    projectCommittedOwnership({ sessionId: (result.ownership || result).sessionId })
    return result
  }
  const authorized = (operation, input, records, commit) => {
    const statement = records.release?.statement
    const sessionId = statement?.sessionId || input.sessionId
    const current = getOwnership({ sessionId })
    const request = call(adapters.getHandoffRequest, { operation, input, ownership: current }, 'getHandoffRequest')
    demand(request?.sessionId === sessionId && (!statement || same(request.from, statement.from) && same(request.to, statement.to)),
      'Authentication request does not match handoff', 'id_conflict')
    if (['begin', 'release'].includes(operation)) demand(request.auth?.peerId === peerId && request.from.peerId === peerId,
      'Local owner authorization is required', 'wrong_owner')
    demand(typeof identities.withAuthorizedOwnershipHandoff === 'function', 'Identity handoff authorization is not configured', 'workspace_denied')
    return identities.withAuthorizedOwnershipHandoff(request, records, context => transaction(state => commit(state, context, request)))
  }
  const beginOwnershipRelease = input => {
    const { sessionId, expectedOwner, expectedRevision, handoffId } = input
    validateContract('uuid', sessionId)
    validateContract('uuid', handoffId)
    validateContract('owner', expectedOwner)
    demand(Number.isSafeInteger(expectedRevision) && expectedRevision > 0, 'Expected ownership revision is required')
    const result = authorized('begin', input, {}, (state, context, request) => {
      const current = state.ownership[sessionId]
      demand(current && expectedOwner.peerId === peerId, 'Local canonical ownership is required', 'wrong_owner')
      const key = `${sessionId}:${handoffId}`
      const previous = state.ownershipHandoffs[key]
      const begin = { sessionId, expectedOwner, expectedRevision, handoffId, from: request.from, to: request.to }
      if (previous) {
        demand(previous.begin && same(previous.begin, begin), 'Handoff ID was reused', 'id_conflict')
        return current
      }
      demand(same(ownerOf(current), expectedOwner) && current.revision === expectedRevision && same(current.current, request.from),
        'Ownership changed before quiescing', 'stale_epoch')
      const next = quiescingOwnershipState(current, handoffId)
      state.ownership[sessionId] = next
      state.ownershipHandoffs[key] = { begin: copy(begin), quiescing: copy(next), release: null, acceptance: null }
      return next
    })
    return projectAfter(result)
  }
  const prepareOwnershipCheckpoint = ({ sessionId }) => transaction(state => {
    const current = state.ownership[sessionId]
    demand(current?.current.peerId === peerId, 'Local owner checkpoint required', 'wrong_owner')
    const payload = makeOwnershipCheckpoint(state, current)
    return { payload, sha256: contentDigest(payload) }
  })
  const releaseOwnership = ({ release }) => {
    validateContract('ownershipRelease', release)
    const result = authorized('release', { release }, { release }, (state, context) => {
      const source = release.statement
      const key = ownershipRecordKey(source)
      const saved = state.ownershipHandoffs[key]
      const current = state.ownership[source.sessionId]
      // Authentication/signatures are rechecked by identity even for replays.
      if (saved?.release) {
        ownershipReplayOutcome(release, saved.release)
        return { ownership: current, release: saved.release }
      }
      demand(saved?.begin && same(saved.begin.to, source.to), 'Release requires its exact pending handoff', 'id_conflict')
      const next = releasedOwnershipState(current, release, context)
      const payload = makeOwnershipCheckpoint(state, current)
      validateOwnershipCheckpoint(payload, release)
      demand(call(adapters.verifyCheckpoint, { checkpoint: source.checkpoint, payload, release, direction: 'release' }, 'verifyCheckpoint') === true,
        'Final checkpoint content did not verify', 'content_invalid')
      demand(call(adapters.verifyQuiescence, { release, ownership: current, payload }, 'verifyQuiescence') === true,
        'Durable native quiescence evidence did not verify', 'execution_uncertain')
      // These hooks only read durable evidence. No native stopping, content
      // writes or identity reentry is allowed inside this atomic transaction.
      state.ownership[source.sessionId] = next
      saved.release = copy(release)
      state.ownershipCheckpoints[source.sessionId] = { releaseSha256: ownershipStatementDigest(source),
        checkpoint: copy(source.checkpoint), payload, quiescence: copy(source.quiescence) }
      state.ownershipOutbox[`release:${key}`] = { kind: 'ownership_release', record: copy(release), recipient: source.to.peerId }
      return { ownership: next, release }
    })
    return projectAfter(result)
  }

  // Verify a full predecessor chain, never just a caller's larger revision.
  // Previously committed local receipts are already durable evidence. For a
  // fresh replica every signer must resolve through the current identity fence.
  const verifyHistory = (state, payload, context) => {
    demand(Array.isArray(payload.history), 'Checkpoint ownership history is required', 'content_invalid')
    let expected = initialOwnership({ sessionId: payload.ownership.sessionId, origin: payload.ownership.origin,
      ancestry: payload.ownership.ancestry, current: payload.history[0]?.release.statement.from || payload.ownership.current })
    for (const item of payload.history) {
      validateContract('ownershipRelease', item.release)
      validateContract('ownershipAcceptance', item.acceptance)
      const source = item.release.statement
      const saved = state.ownershipHandoffs[ownershipRecordKey(source)]
      if (saved?.release && saved?.acceptance) {
        ownershipReplayOutcome(item.release, saved.release)
        ownershipReplayOutcome(item.acceptance, saved.acceptance)
      } else {
        verifyOwnershipSignature(item.release, context.resolveTrustedKey({ peerId: source.from.peerId, keyId: item.release.authentication.keyId }))
        verifyOwnershipSignature(item.acceptance, context.resolveTrustedKey({ peerId: source.to.peerId, keyId: item.acceptance.authentication.keyId }))
      }
      const quiescing = quiescingOwnershipState(expected, source.handoffId)
      demand(source.sessionId === expected.sessionId && same(source.from, expected.current) &&
        same(source.origin, expected.origin) && same(source.ancestry, expected.ancestry) &&
        source.expectedRevision === quiescing.revision && source.predecessorReleaseSha256 === expected.predecessorReleaseSha256,
      'Ownership predecessor chain changed', 'stale_epoch')
      const accepted = item.acceptance.statement
      const digest = ownershipStatementDigest(source)
      demand(accepted.sessionId === source.sessionId && accepted.handoffId === source.handoffId &&
        accepted.releaseSha256 === digest && accepted.checkpointSha256 === source.checkpoint.sha256 &&
        accepted.revision === source.expectedRevision + 2 && same(accepted.owner, source.to),
      'Historical acceptance changed release', 'id_conflict')
      expected = validateContract('ownershipState', { ...expected, current: copy(source.to), revision: accepted.revision,
        predecessorReleaseSha256: digest })
    }
    demand(same(quiescingOwnershipState(expected, payload.ownership.handoff.handoffId), payload.ownership),
      'Checkpoint has a missing ownership predecessor', 'stale_epoch')
  }

  const activateOwnership = ({ release, acceptance }) => {
    validateContract('ownershipRelease', release)
    validateContract('ownershipAcceptance', acceptance)
    demand(release.statement.to.peerId === peerId, 'Only the named successor can activate', 'wrong_owner')
    const result = authorized('activate', { release, acceptance }, { release, acceptance }, (state, context) => {
      const source = release.statement
      const key = ownershipRecordKey(source)
      const saved = state.ownershipHandoffs[key]
      const current = state.ownership[source.sessionId]
      if (saved?.acceptance) {
        ownershipReplayOutcome(release, saved.release)
        ownershipReplayOutcome(acceptance, saved.acceptance)
        return { ownership: current, acceptance: saved.acceptance }
      }
      if (saved?.release) ownershipReplayOutcome(release, saved.release)
      const imported = call(adapters.readCheckpoint, { release, retained: state.ownershipCheckpoints[source.sessionId] || null }, 'readCheckpoint')
      const payload = validateOwnershipCheckpoint(imported?.payload, release)
      demand(call(adapters.verifyCheckpoint, { checkpoint: source.checkpoint, payload, release, direction: 'activate' }, 'verifyCheckpoint') === true,
        'Imported checkpoint content did not verify', 'content_invalid')
      // The adapter verifies durable native mappings/receipts, materialized
      // content and the release receipt from the direct authenticated exchange.
      demand(call(adapters.verifyImport, { release, acceptance, imported }, 'verifyImport') === true,
        'Durable release or native checkpoint import did not verify', 'execution_uncertain')
      validateContract('localId', imported.localSessionId)
      validateContract('localId', imported.localWorkspaceId)
      demand(imported.nativeMappings && typeof imported.nativeMappings === 'object' && !Array.isArray(imported.nativeMappings),
        'Verified native import mappings are required', 'content_invalid')
      verifyHistory(state, payload, context)
      const released = releasedOwnershipState(payload.ownership, release, context)
      // Fresh imports are replicas until this commit. A local record can never
      // be rolled back or skipped, even by an otherwise valid signed release.
      const currentReplica = current && current.current.peerId !== peerId && current.phase === 'active' &&
        same(quiescingOwnershipState(current, source.handoffId), payload.ownership)
      demand(!current || same(current, released) || currentReplica, 'Activation conflicts with canonical ownership', 'stale_epoch')
      assertDrained(state, source.sessionId)
      const next = activatedOwnershipState(released, release, acceptance, context)
      mergeOwnershipCheckpoint(state, payload)
      // nativeMappings maps every retained source native reservation key to
      // native:<destination local session ID>:<destination request ID>. The
      // importer proves the corresponding native receipts exist before commit.
      // Retain source keys too, so neither naming scheme can repeat execution.
      const nativeKeys = Object.keys(payload.tables.reservations).filter(key => key.startsWith('native:'))
      demand(Object.keys(imported.nativeMappings).length === nativeKeys.length, 'Native import mapping coverage changed', 'content_invalid')
      for (const sourceKey of nativeKeys) {
        const destination = imported.nativeMappings[sourceKey]
        const prefix = `native:${imported.localSessionId}:`
        demand(typeof destination === 'string' && destination.startsWith(prefix), 'Native import mapping changed session', 'id_conflict')
        validateContract('localId', destination.slice(prefix.length))
        const logicalKey = payload.tables.reservations[sourceKey]
        demand(!state.reservations[destination] || state.reservations[destination] === logicalKey, 'Imported native request is already reserved', 'id_conflict')
        state.reservations[destination] = logicalKey
      }
      const oldAggregate = state.aggregates[keyOf({ target: { sessionId: source.sessionId }, owner: ownerOf(released) })]
      const target = { ...oldAggregate.target, peerId, workspaceId: source.to.workspaceId, workspaceAlias: source.to.workspaceAlias }
      const owner = ownerOf(next)
      const aggregateKey = keyOf({ target, owner })
      demand(!state.aggregates[aggregateKey], 'Successor aggregate already exists without acceptance', 'id_conflict')
      state.aggregates[aggregateKey] = { ...copy(oldAggregate), target, owner, localSessionId: imported.localSessionId,
        revision: oldAggregate.revision + 1, activeEffect: null }
      state.ownership[source.sessionId] = next
      state.ownershipBindings[source.sessionId] = { localSessionId: imported.localSessionId, localWorkspaceId: imported.localWorkspaceId }
      state.ownershipHandoffs[key] = { ...saved, release: copy(release), acceptance: copy(acceptance) }
      state.ownershipCheckpoints[source.sessionId] = { releaseSha256: ownershipStatementDigest(source),
        checkpoint: copy(source.checkpoint), payload: copy(payload), quiescence: copy(source.quiescence), nativeMappings: copy(imported.nativeMappings) }
      state.ownershipOutbox[`acceptance:${key}`] = { kind: 'ownership_acceptance', record: copy(acceptance), recipient: source.from.peerId }
      return { ownership: next, acceptance }
    })
    return projectAfter(result)
  }
  // The former owner records the authenticated successor receipt as a replica
  // of the SAME canonical record. Its old release tombstone remains immutable.
  // This never activates execution on the former owner or imports native state.
  const recordOwnershipAcceptance = ({ release, acceptance }) => {
    validateContract('ownershipRelease', release)
    validateContract('ownershipAcceptance', acceptance)
    demand(release.statement.from.peerId === peerId && release.statement.to.peerId !== peerId,
      'Successor acknowledgements are recorded by the former owner', 'wrong_owner')
    const result = authorized('observe', { release, acceptance }, { release, acceptance }, (state, context) => {
      const source = release.statement
      const key = ownershipRecordKey(source)
      const saved = state.ownershipHandoffs[key]
      demand(saved?.release, 'A durable local release is required', 'stale_state')
      ownershipReplayOutcome(release, saved.release)
      const current = state.ownership[source.sessionId]
      if (saved.acceptance) {
        ownershipReplayOutcome(acceptance, saved.acceptance)
        return { ownership: current, acceptance: saved.acceptance }
      }
      const next = activatedOwnershipState(current, release, acceptance, context)
      saved.acceptance = copy(acceptance)
      state.ownership[source.sessionId] = next
      return { ownership: next, acceptance }
    })
    return projectAfter(result)
  }
  const getOwnershipHandoff = ({ sessionId, handoffId }) => transaction(state => state.ownershipHandoffs[`${sessionId}:${handoffId}`] || null)
  const getOwnershipCheckpoint = ({ sessionId }) => transaction(state => state.ownershipCheckpoints[sessionId] || null)
  // Dedicated direct-peer exchange, deliberately absent from lifecycle outbox
  // and broker subjects. Receipts/tombstones never expire on transport ACK/TTL.
  const listOwnershipOutbox = options => transaction(state => page(Object.values(state.ownershipOutbox), options))
  return { getOwnership, withCommittedOwnership, withOwnershipFence, beginOwnershipRelease, releaseOwnership, activateOwnership,
    prepareOwnershipCheckpoint, projectCommittedOwnership, getOwnershipHandoff, getOwnershipCheckpoint, listOwnershipOutbox,
    recordOwnershipAcceptance }
}

module.exports = { createOwnership }
