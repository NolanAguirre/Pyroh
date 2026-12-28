const { isDeepStrictEqual } = require('node:util')
const config = require('../../config')
const questions = require('../../store/questionStore')
const paths = require('../../store/paths')
const { readJson } = require('../../store/jsonFile')
const { contentDigest, contractError } = require('../contracts')
const { load } = require('../flag')
const { validAnswer } = require('./questionContent')

// Only accept questions actually published for this session and run.
const answerTarget = (command, mapping) => {
  const { questionId, expectedRevision } = command.payload
  const { localSessionId, localRunId, runId, aggregate } = mapping
  const published = aggregate.data?.openQuestions?.find(item => item.questionId === questionId)
  if (!published || published.runId !== runId || published.revision !== expectedRevision ||
      command.target.runId !== runId) return null
  const { identities, peerId } = load('runtime').services()
  const entity = identities.resolveEntity(questionId)
  if (entity?.kind !== 'question' || entity.originPeerId !== peerId || entity.localId !== published.localId) return null
  const question = questions.loadQuestion(localSessionId, entity.localId, config.writeDir)
  return question?.id === entity.localId && question.runId === localRunId && question.status === 'pending'
    ? question : null
}

// completeEffect calls this again under the lifecycle lock. Only native
// files are read. Neither the command receipt nor the proof stores the value.
const answerReceipt = ({ intent, command, proof }) => {
  const { sessionId, runId, requestId } = intent.native
  if (intent.kind !== 'answer' || command.type !== 'answer' || command.id !== requestId ||
      proof.reference !== 'answer:' + intent.id || proof.questionId !== command.payload.questionId) return null
  const session = readJson(paths.sessionFile(sessionId, config.writeDir))
  const run = readJson(paths.runFile(sessionId, runId, config.writeDir))
  if (session?.id !== sessionId || session.distributedIdentity?.ref.sessionId !== command.target.sessionId ||
      session.remoteParent?.peerId !== command.issuer.peerId ||
      session.remoteParent.parentSessionId !== command.issuer.sessionId ||
      session.remoteParent.parentRunId !== command.issuer.runId ||
      run?.id !== runId || run.sessionId !== sessionId) return null
  const question = questions.loadQuestion(sessionId, proof.localId, config.writeDir)
  if (question?.id !== proof.localId || question.runId !== runId || question.secret) return null
  const evidence = { sessionId, runId, requestId, questionId: proof.questionId, localId: question.id }
  if (proof.noEffect) {
    if (question.status === 'pending' && !run.endedAt) return null
    return { ...evidence, closed: true }
  }
  const saved = readJson(paths.answerFile(sessionId, question.id, config.writeDir))
  if (question.status !== 'answered' || saved?.id !== question.id || saved.answeredAt !== question.answeredAt ||
      !isDeepStrictEqual(saved.answer, question.answer)) return null
  return { ...evidence, answeredAt: saved.answeredAt, answer: saved.answer }
}

const applyAnswer = (command, key, mapping, value, refuse) => {
  const question = answerTarget(command, mapping)
  if (!question) return refuse('question_closed')
  if (question.secret) return refuse('workspace_denied')
  if (!validAnswer(question, value)) return refuse('content_invalid')
  const { localSessionId: sessionId, localRunId: runId } = mapping
  const native = { sessionId, runId, requestId: command.id }
  let noEffect = false
  const dispatch = ({ authorization }) => {
    if (authorization.localWorkspaceId !== mapping.localWorkspaceId) {
      throw contractError('Remote workspace changed', 'workspace_denied')
    }
    const run = readJson(paths.runFile(sessionId, runId, config.writeDir))
    if (run?.id !== runId || run.sessionId !== sessionId) throw contractError('Missing question run', 'stale_state')
    if (run.endedAt) {
      noEffect = true
      return
    }
    // The existing per-question lock chooses the single winner against a
    // concurrent local answer or cancellation and repairs interrupted writes.
    try {
      questions.answer(sessionId, question.id, value, config.writeDir)
    } catch (error) {
      if (error.message !== 'Question is no longer pending') throw error
      noEffect = true
    }
  }
  const readReceipt = ({ intent }) => {
    const proof = { reference: 'answer:' + intent.id, nativeRequestId: command.id, nativeRunId: runId,
      questionId: command.payload.questionId, localId: question.id, noEffect }
    const evidence = answerReceipt({ command, intent, proof })
    if (!evidence || !noEffect && !isDeepStrictEqual(evidence.answer, value)) return null
    proof.sha256 = contentDigest(evidence)
    if (noEffect) return { outcome: 'rejected', reason: 'question_closed', proof }
    return { outcome: 'applied', proof }
  }
  return load('ownership').applyOnce(key, { native, contentReady: true, dispatch, readReceipt })
}

module.exports = { applyAnswer, answerReceipt, answerTarget }
