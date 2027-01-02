const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const config = require('../../config')
const store = require('../../store/sessionStore')
const locks = require('../../store/sessionLock')
const paths = require('../../store/paths')
const { readJson } = require('../../store/jsonFile')
const { agentPrompt } = require('../../prompt/provenance')
const { readReceipt } = require('../../harness/spawnRecord')
const { contentDigest, contractError } = require('../contracts')
const { load } = require('../flag')
const { validateSpawn, readSettings, checkLocal } = require('./validation')
const { reasoningOptions } = require('./input')
const { readOwner, saveOwner, withLaunchLock, parentOf, mappingFor, bindOwner, ownerEvent } = require('./owners')

const permanent = new Set(['invalid_contract', 'content_invalid', 'content_conflict', 'id_conflict',
  'missing_capability', 'workspace_denied', 'untrusted_peer', 'wrong_owner', 'incompatible_version'])

// spawnRun generates the request id internally. Resolve it once while the
// session lease is held, then verify the immutable native receipt by id, even
// if the local session has since archived that request for a later turn.
const launchReceipt = ({ intent, command, proof }) => {
  const mapping = readOwner(command.target.sessionId)
  if (!mapping?.localRequestId || !mapping.localRunId || mapping.intentId !== intent.id ||
      intent.kind !== 'remote_spawn' || intent.native.sessionId !== mapping.sessionId ||
      intent.native.requestId !== command.id || intent.native.runId !== mapping.runId ||
      mapping.runId !== command.payload.runId || !isDeepStrictEqual(mapping.remoteParent, parentOf(command)) ||
      proof.reference !== 'spawn:' + intent.id) return null
  const { localSessionId, localRequestId, localRunId } = mapping
  const request = { version: 1, sessionId: localSessionId, requestId: localRequestId }
  const record = readReceipt(request, config.writeDir)
  const args = [command.payload.execution.mode, localSessionId, '--run-id', localRunId]
  if (!record?.reply || !isDeepStrictEqual(args, record.args) ||
      !Object.keys(request).every(key => record[key] === request[key] && record.reply[key] === request[key]) ||
      record.reply.ok !== !proof.noEffect || (record.reply.ok ? record.state !== 'launched' :
        !['failed', 'cancelled'].includes(record.state))) return null
  const run = readJson(paths.runFile(localSessionId, localRunId, config.writeDir))
  if (run?.id !== localRunId || run.sessionId !== localSessionId ||
      (run.mode === 'plan' ? 'plan' : 'run') !== args[0]) return null
  return { mapping, record }
}

const launch = (command, key, input, native) => {
  const { spawnLedger } = load('runtime').services()
  let lease
  let mapping
  let failure
  const dispatch = ({ intent, authorization }) => {
    checkLocal(input, authorization)
    const { provider, model, mode, depth, task } = input
    const workspaceId = authorization.localWorkspaceId
    const session = store.createSession({ workspaceId, provider, model, mode, ...reasoningOptions(input) }, config.writeDir)
    lease = locks.acquire(session.id, config.writeDir)
    mapping = saveOwner(mappingFor(command, intent, session))
    store.updateSession(session.id, { remoteParent: mapping.remoteParent, spawnDepth: depth, mode,
      fileWatcherAccess: input.fileWatcherAccess ?? 'none' }, config.writeDir)
    const promptProvenance = agentPrompt(task, 'Task from parent agent')
    try {
      require('../../harness/Harness').spawnRun(session.id, command.payload.execution.mode, {
        mode, prompt: task, promptProvenance,
        onPrepared: run => {
          mapping = saveOwner({ ...mapping, localRunId: run.id })
        },
      })
    } catch (error) {
      // Only an exact durable negative native reply can turn this into a
      // rejection. A lost reply or a throw after launch remains uncertain.
      failure = error
    }
  }

  const complete = ({ intent }) => {
    const { localSessionId, localRunId } = mapping
    const current = readJson(path.join(paths.sessionDir(localSessionId, config.writeDir), 'spawn-request.json'))
    if (!localRunId || !current?.reply) {
      if (failure) throw failure
      return null
    }
    mapping = saveOwner({ ...mapping, localRequestId: current.requestId })
    const proof = { reference: 'spawn:' + intent.id, nativeRequestId: intent.native.requestId,
      nativeRunId: intent.native.runId, noEffect: current.reply.ok === false }
    const evidence = launchReceipt({ intent, command, proof })
    if (!evidence) return null
    proof.sha256 = contentDigest(evidence)
    if (proof.noEffect) return { outcome: 'rejected', reason: 'native_failure', proof }
    const expectedRevision = spawnLedger.linkSession(command, intent, localSessionId)
    bindOwner(mapping)
    const patch = { state: 'executing', runId: mapping.runId }
    return { outcome: 'applied', proof,
      transition: { target: command.target, owner: command.owner, expectedRevision, patch },
      events: [ownerEvent(mapping, 'session_state', patch)], recipients: [command.issuer.peerId] }
  }

  try {
    return load('ownership').applyOnce(key, { kind: 'remote_spawn', native, contentReady: true,
      dispatch, readReceipt: complete })
  } finally {
    lease?.release()
  }
}

const handleSpawn = async (command, key) => {
  const { peerId, storage, identities, spawnLedger } = load('runtime').services()
  validateContractKey(command, key)
  if (!spawnLedger.pending(command)) return storage.getReceipt(key)
  let input
  let reason
  try {
    validateSpawn(command, key, peerId)
    input = await readSettings(command)
  } catch (error) {
    reason = error.code === 'hash_mismatch' ? 'content_invalid' : error.code
    if (!permanent.has(reason)) throw error
  }

  return withLaunchLock(key.sessionId, () => {
    const pending = spawnLedger.pending(command)
    if (!pending || !storage.preparePeerCommand({ command, ticketId: pending.ticketId })) return storage.getReceipt(key)
    if (reason) return spawnLedger.reject(command, reason)
    // Pulled commands already have the authorizeCommand-equivalent admission
    // ticket from withVerifiedPull. No bearer is forwarded to this handler.
    try {
      identities.withAuthorizedEffect(pending.ticketId, command, scope => checkLocal(input, scope))
      if (readOwner(key.sessionId) || identities.resolveEntity(key.sessionId) ||
          identities.resolveEntity(command.payload.runId)) return spawnLedger.reject(command, 'id_conflict')
    } catch (error) {
      if (!permanent.has(error.code)) throw error
      return spawnLedger.reject(command, error.code)
    }
    // These immutable adapter ids address the launch mapping. The native
    // store chooses all three physical ids, so this is not native_spawn_v1.
    const native = pending.native || { sessionId: key.sessionId, runId: command.payload.runId, requestId: command.id }
    return launch(command, key, input, native)
  })
}

const validateContractKey = (command, key) => {
  if (command.type !== 'spawn' || key.commandId !== command.id ||
      key.sessionId !== command.target.sessionId || key.issuerPeerId !== command.issuer.peerId) {
    throw contractError('Mismatched spawn key', 'id_conflict')
  }
}

module.exports = { handleSpawn, launchReceipt }
