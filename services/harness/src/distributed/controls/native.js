const config = require('../../config')
const store = require('../../store/sessionStore')
const paths = require('../../store/paths')
const { readJson } = require('../../store/jsonFile')
const queue = require('../../store/queuedMessageStore')
const { agentPrompt } = require('../../prompt/provenance')
const { contentDigest, contractError } = require('../contracts')
const { load } = require('../flag')

// Called again under the lifecycle lock by completeEffect. Read only native
// files here. The delivery lock keeps the queue pump from consuming the row.
const nativeReceipt = ({ intent, command, proof }) => {
  const { sessionId, runId, requestId } = intent.native
  if (intent.kind !== command.type || requestId !== command.id ||
      proof.reference !== command.type + ':' + intent.id) return null
  const session = readJson(paths.sessionFile(sessionId, config.writeDir))
  if (session?.id !== sessionId || session.distributedIdentity?.ref.sessionId !== command.target.sessionId ||
      session.remoteParent?.peerId !== command.issuer.peerId ||
      session.remoteParent.parentSessionId !== command.issuer.sessionId ||
      session.remoteParent.parentRunId !== command.issuer.runId) return null
  if (command.type === 'follow_up') {
    if (!proof.queued || runId !== command.payload.runId) return null
    const message = queue.read(sessionId, config.writeDir).messages.find(item => item.id === proof.messageId)
    if (!message || message.mode !== session.mode || message.promptProvenance?.messageType !== 'agent' ||
        contentDigest(message.text) !== proof.textSha256) return null
    return { sessionId, runId, requestId, message }
  }
  const run = readJson(paths.runFile(sessionId, runId, config.writeDir))
  if (command.type !== 'stop' || run?.sessionId !== sessionId || run.id !== runId) return null
  if (proof.noEffect) return run.endedAt ? { sessionId, runId, endedAt: run.endedAt } : null
  const control = readJson(paths.controlFile(sessionId, config.writeDir))
  // The daemon can consume control.json before the receipt is read.
  if (session.status !== 'stopped' && !['stopped', 'cancelled'].includes(run.status) &&
      !(control?.intent === 'stop' && control.at >= intent.dispatchedAt)) return null
  return { sessionId, runId, requestId, intent: 'stop' }
}

const apply = (command, key, mapping, text) => {
  const { localSessionId: sessionId, localRunId, aggregate } = mapping
  const queued = command.type === 'follow_up'
  const native = { sessionId, requestId: command.id, runId: queued ? command.payload.runId : localRunId }
  let messageId
  let noEffect = false
  const dispatch = ({ authorization }) => {
    if (authorization.localWorkspaceId !== mapping.localWorkspaceId) {
      throw contractError('Remote workspace changed', 'workspace_denied')
    }
    const Harness = require('../../harness/Harness')
    if (queued) {
      const message = Harness.queue(sessionId, { prompt: text, mode: mapping.session.mode,
        promptProvenance: agentPrompt(text, 'Follow-up from parent agent') })
      messageId = message.id
    } else {
      const run = store.loadRun(sessionId, localRunId, config.writeDir)
      if (run?.endedAt) noEffect = true
      else if (run?.sessionId === sessionId && run.id === localRunId) Harness.stop(sessionId, { delegated: true })
      else throw contractError('Missing controlled run', 'stale_state')
    }
  }

  const readReceipt = ({ intent }) => {
    const proof = { reference: command.type + ':' + intent.id, nativeRequestId: native.requestId,
      nativeRunId: native.runId, noEffect,
      ...(queued && { queued, messageId, textSha256: contentDigest(text) }) }
    const evidence = nativeReceipt({ command, intent, proof })
    if (!evidence) return null
    proof.sha256 = contentDigest(evidence)
    if (noEffect) return { outcome: 'rejected', reason: 'stale_state', proof }
    if (!queued) return { outcome: 'applied', proof }
    const reservation = { commandId: command.id, runId: native.runId, messageId }
    const data = { ...aggregate.data, followUps: [...(aggregate.data?.followUps || []), reservation] }
    return { outcome: 'applied', proof, transition: { target: command.target, owner: command.owner,
      expectedRevision: aggregate.revision, patch: { data } } }
  }

  return load('ownership').applyOnce(key, { native, contentReady: queued, dispatch, readReceipt })
}

module.exports = { nativeReceipt, apply }
