const { randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const config = require('../../config')
const { readJson, writeJson } = require('../../store/jsonFile')
const store = require('../../store/sessionStore')
const { bindDistributedRun } = require('../../store/sessionRecord')
const { DEFAULTS, PROTOCOL, contentDigest, validateContract } = require('../contracts')
const { load } = require('../flag')
const { prepare, settings, readInput, reasoningOptions } = require('./input')
const { recordFile, isShadow, description, withShadow, transition, register: registerShadow } = require('./shadow')
const { handleSpawn, launchReceipt } = require('./launch')
const { ownerFor, listOwners, ownerEvent } = require('./owners')
const { step, publishState } = require('./watch')

const submit = ({ identities, storage }, command, shadow, child, save) => {
  try {
    load('compat').requireAgreement(command.owner.peerId, command.protocol)
    identities.grantCommandContent(command)
    storage.submitCommand({ command, recipients: [command.owner.peerId] })
    writeJson(recordFile(command.id), { submitted: true })
  } catch (error) {
    // A failure after the lifecycle rename must not turn committed work
    // into a failed child. Recovery can repeat the identical submission.
    const receipt = storage.getReceipt({ issuerPeerId: command.issuer.peerId, commandId: command.id })
    if (receipt?.commandSha256 === contentDigest(command)) return
    transition(shadow, child, save, 'rejected', error.message || error.code || 'Remote submission failed')
  }
}

const issue = ({ parent, context, child, agent, target }) => {
  const services = load('runtime').services()
  const { identities, storage, peerId } = services
  const alias = agent.target
  const destination = identities.resolveTarget({ alias, localWorkspaceId: parent.workspaceId, operation: 'spawn' })
  const compat = load('compat')
  const { capabilities } = compat.requireAgreement(destination.peerId)
  const { input, provider, model, mode, entry } = target
  if (input.workspaceId !== parent.workspaceId || input.ref.sourcePeerId !== peerId ||
      !isDeepStrictEqual(input.selection, settings(parent, target, capabilities))) throw new Error('Remote child settings changed during preparation')
  const { ref: issuer, ancestry } = bindDistributedRun(parent.id, context.runId,
    { ownership: storage.identityOwnership }, config.writeDir)
  if (issuer.peerId !== peerId || issuer.workspaceId !== destination.issuerWorkspaceId) {
    throw new Error('Remote spawn requires a local parent in the configured workspace')
  }

  const session = store.createSession({ workspaceId: parent.workspaceId, provider, model, ...reasoningOptions(target) }, config.writeDir)
  child.sessionId = session.id
  child.runId = store.genId('r')
  const remote = { peerId: destination.peerId, alias, commandId: randomUUID(), state: 'pending' }
  // Only map native IDs here. Binding the shadow as a local owner would
  // let this installation execute commands for the other peer.
  const reserve = (kind, localId) => identities.ensureEntity({ kind, localId, originPeerId: remote.peerId }).distributedId
  const issuedAt = Date.now()
  const command = validateContract('command', {
    protocol: PROTOCOL, kind: 'command', type: 'spawn', id: remote.commandId,
    correlationId: remote.commandId, causationId: null, issuer,
    target: { peerId: remote.peerId, workspaceId: destination.workspaceId, workspaceAlias: destination.workspaceAlias,
      sessionId: reserve('session', child.sessionId), runId: null },
    owner: { peerId: remote.peerId, epoch: 1 }, expected: { epoch: 0, state: 'absent' },
    ancestry: { root: ancestry.root, parent: issuer, ancestors: [...ancestry.ancestors, issuer], depth: ancestry.depth + 1 },
    issuedAt, expiresAt: issuedAt + DEFAULTS.commandTtlMs.spawn, native: null, syncBoundary: null,
    payload: { runId: reserve('run', child.runId), execution: { kind: 'turn', mode: mode === 'plan' ? 'plan' : 'run' },
      input: input.ref, dontReturn: child.dontReturn },
  })
  const shadow = store.updateSession(session.id, {
    parentSessionId: parent.id, parentRunId: context.runId, rootSessionId: parent.rootSessionId || parent.id,
    childKind: 'delegation', delegationMode: entry.base, mode, remote,
    ...(parent.spawnDepth !== undefined ? { spawnDepth: parent.spawnDepth + 1 } : {}),
    ...(parent.archived ? { archived: true } : {}),
  }, config.writeDir)

  // The parent record lock covers both writes and submission. A crash after
  // saving the IDs leaves a complete immutable intent for the normal sweep.
  compat.requireAgreement(remote.peerId)
  writeJson(recordFile(command.id), { command })
  context.save()
  submit(services, command, shadow, child, context.save)
}

const recover = (session, child, saveLocked) => {
  if (!isShadow(session)) return false
  if (child.error || session.remote.state !== 'pending') return true
  const file = recordFile(session.remote.commandId)
  if (!readJson(file)?.command) return true
  const resume = (current, member, save) => {
    const command = readJson(file)?.command
    if (!command || member.error || current.remote.state !== 'pending') return
    const services = load('runtime').services()
    const { storage, peerId } = services
    const receipt = storage.getReceipt({ issuerPeerId: peerId, commandId: current.remote.commandId })
    if (receipt) {
      if (receipt.commandSha256 !== contentDigest(command)) throw new Error('Remote spawn receipt conflict')
      writeJson(file, { submitted: true })
    } else if (member.cancelRequestedAt || current.stopRequestedAt) {
      transition(current, member, save, 'cancelled')
    } else if (Date.now() >= command.expiresAt) {
      transition(current, member, save, 'expired', 'deadline_elapsed')
    } else if (load('compat').negotiated(command.owner.peerId)) {
      // Recovery may precede the first hello after a restart. Keep the
      // durable intent pending until agreement, cancellation or expiry.
      submit(services, command, current, member, save)
    }
  }
  if (saveLocked) resume(session, child, saveLocked)
  else withShadow(session, resume)
  return true
}

const register = peers => {
  registerShadow(peers)
  peers.registerNativeReceipt('spawn', launchReceipt)
  peers.registerHandler('command:spawn', handleSpawn)
}

module.exports = { prepare, issue, readInput, description, isShadow, recover, register,
  ownerFor, listOwners, ownerEvent, publishState, step }
