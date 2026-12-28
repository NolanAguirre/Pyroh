const config = require('../../config')
const questions = require('../../store/questionStore')
const store = require('../../store/sessionStore')
const { load } = require('../flag')
const { prepareQuestion } = require('./questionContent')
const { withDeliveryLock, terminal } = require('./owner')

const publish = async mapping => {
  const { localSessionId, localRunId, sessionId, runId, aggregate, remoteParent } = mapping
  const previous = aggregate.data?.openQuestions || []
  if (!previous.length && (aggregate.activeEffect || aggregate.state !== 'waiting')) return
  const spawn = load('spawn')
  const { identities, storage } = load('runtime').services()
  const records = questions.listQuestions(localSessionId, config.writeDir)
  if (!records.length && !previous.length) return
  const latest = store.listRuns(localSessionId, config.writeDir).at(-1)
  const active = latest?.id === localRunId && !latest.endedAt && !mapping.session.delegationDetached &&
    !terminal(aggregate.state)
  const openQuestions = []
  const events = []
  const current = new Map(records.map(question => [question.id, question]))
  for (const item of previous) {
    const question = current.get(item.localId)
    if (active && item.runId === runId && question?.runId === localRunId && question.status === 'pending') {
      openQuestions.push(item)
      continue
    }
    const state = ['answered', 'cancelled', 'expired'].includes(question?.status) ? question.status : 'expired'
    events.push(spawn.ownerEvent({ ...mapping, runId: item.runId }, 'question', {
      questionId: item.questionId, revision: item.revision + 1, state, content: null, expiresAt: null,
    }))
  }
  // The spawn watcher publishes the waiting state first. This ensures the
  // issuer can use the exact expected state when submitting an answer.
  if (active && !aggregate.activeEffect && aggregate.state === 'waiting') {
    for (const question of records) {
      if (question.runId !== localRunId || question.status !== 'pending' ||
          previous.some(item => item.localId === question.id)) continue
      const { distributedId: questionId } = identities.ensureEntity({ kind: 'question', localId: question.id })
      const content = await prepareQuestion(mapping, question)
      openQuestions.push({ questionId, localId: question.id, runId, revision: 1 })
      events.push(spawn.ownerEvent(mapping, 'question', {
        questionId, revision: 1, state: 'pending', content, expiresAt: null,
      }, { occurredAt: question.createdAt }))
    }
  }
  if (!events.length) return
  // Commit the publication markers with the outbox. A crash cannot skip a
  // pending question or cause the next scan to emit it a second time.
  withDeliveryLock(localSessionId, () => {
    const fresh = spawn.ownerFor(sessionId)
    // A crashed dispatch can leave an uncertain intent. Native closure
    // still removes the mirror without settling or retrying that intent.
    if (!fresh || fresh.aggregate.activeEffect !== aggregate.activeEffect || fresh.aggregate.revision !== aggregate.revision ||
        fresh.runId !== runId || fresh.localSessionId !== localSessionId) return
    storage.commitTransition({ target: fresh.target, owner: fresh.owner, expectedRevision: aggregate.revision,
      patch: { data: { ...aggregate.data, openQuestions } }, events, recipients: [remoteParent.peerId] })
  })
}

const step = async () => {
  for (const mapping of load('spawn').listOwners()) {
    try { await publish(mapping) } catch {
      process.stderr.write('distributed question publication deferred\n')
    }
  }
}

module.exports = { step }
