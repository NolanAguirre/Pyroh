const fs = require('node:fs')
const path = require('node:path')
const config = require('../../config')
const store = require('../../store/sessionStore')
const fileLock = require('../../store/fileLock')
const { readJson, writeJson } = require('../../store/jsonFile')
const { validateContract, contractError } = require('../contracts')
const { load } = require('../flag')
const { isShadow, prepareSubmission } = require('./issuer')
const { readQuestion, prepareAnswer, validAnswer } = require('./questionContent')

const directory = path.join(config.writeDir, 'distributed', 'questions')
const fileFor = id => path.join(directory, validateContract('localId', id) + '.json')
const withMirror = (id, action) => {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const lease = fileLock.acquire(fileFor(id) + '.lock', { timeout: 5000 })
  try { return action() } finally { lease.release() }
}

const shadow = id => {
  validateContract('localId', id)
  if (!/^s_[a-zA-Z0-9_]+$/.test(id)) throw contractError('Invalid child session')
  const session = store.loadSession(id, config.writeDir)
  if (session?.id !== id || !isShadow(session)) throw contractError('Unknown remote child', 'unknown_child')
  return session
}

const read = session => {
  const saved = readJson(fileFor(session.id))
  if (saved?.commandId === session.remote.commandId && saved.peerId === session.remote.peerId) return saved
  return { commandId: session.remote.commandId, peerId: session.remote.peerId, sequence: '0', questions: {} }
}

const current = (saved, event) => saved.eventId === event.id || BigInt(saved.sequence) >= BigInt(event.sequence)
const mirror = async (event, { ownerPeerId, sessionId, eventId }) => {
  const { identities, storage, controlLedger } = load('runtime').services()
  const { questionId, revision, state } = event.payload
  const entity = identities.resolveEntity(sessionId)
  const run = identities.resolveEntity(event.target.runId)
  if (event.id !== eventId || event.owner.peerId !== ownerPeerId || event.target.sessionId !== sessionId ||
      event.issuer.runId !== event.target.runId || entity?.kind !== 'session' || entity.originPeerId !== ownerPeerId ||
      run?.kind !== 'run' || run.originPeerId !== ownerPeerId) return false
  const session = shadow(entity.localId)
  if (session.remote.peerId !== ownerPeerId || session.remote.commandId !== event.causationId) return false
  if (current(read(session), event)) return
  const pending = state === 'pending'
  const details = pending ? await readQuestion(event) : null
  return withMirror(session.id, () => {
    const fresh = shadow(session.id)
    const saved = read(fresh)
    if (current(saved, event)) return
    storage.preparePeerEvent(event)
    const view = controlLedger.snapshot(fresh.remote)
    if (view?.spawn.id !== event.causationId || view.spawn.target.sessionId !== sessionId ||
        fresh.remote.peerId !== ownerPeerId) return false
    const previous = saved.questions[questionId]
    if (previous && (previous.runId !== run.localId || previous.revision >= revision)) return false
    if (pending) {
      if (view.runId !== event.target.runId) return false
      saved.questions[questionId] = { id: questionId, runId: run.localId, revision, status: state,
        createdAt: event.occurredAt, ...details }
    } else {
      delete saved.questions[questionId]
    }
    // Save the event cursor and the projection together before peer ACK of
    // application. Redelivery after a crash needs no second content fetch.
    writeJson(fileFor(session.id), { ...saved, eventId, sequence: event.sequence })
  })
}

// The delegation record reader can run inside native dispatch. Read only
// the shadow file here and never acquire identity or lifecycle locks.
const pendingFor = session => Object.values(read(session).questions).sort((a, b) => a.createdAt - b.createdAt)
const list = childSessionId => pendingFor(shadow(childSessionId))

const answer = async (childSessionId, questionId, value) => {
  validateContract('uuid', questionId)
  const { identities, controlLedger, peerId } = load('runtime').services()
  const closed = () => contractError('Question is no longer pending', 'question_closed')
  const selection = () => {
    const session = shadow(childSessionId)
    const question = read(session).questions[questionId]
    if (question?.status !== 'pending') throw closed()
    if (question.secret) throw contractError('Secret questions require a local answer', 'secret_question')
    if (!validAnswer(question, value)) throw contractError('Invalid answer', 'invalid_answer')
    const view = controlLedger.snapshot(session.remote)
    const run = identities.findEntity({ kind: 'run', localId: question.runId, originPeerId: session.remote.peerId })
    if (!run || view?.runId !== run.distributedId || view.state !== 'waiting') throw closed()
    return { session, question, view }
  }
  const { session, question, view } = selection()
  const file = prepareAnswer(peerId, value)
  const submit = prepareSubmission(session, view, 'answer',
    { questionId, expectedRevision: question.revision, answer: file.ref }, file.byteLength)
  await file.save()
  return withMirror(childSessionId, () => {
    const fresh = selection()
    if (fresh.view.spawn.id !== view.spawn.id || fresh.view.runId !== view.runId ||
        fresh.question.revision !== question.revision) throw closed()
    if (fresh.view.pending.some(item => item.questionId === questionId && item.expiresAt > Date.now())) {
      throw contractError('Answer already submitted', 'answer_pending')
    }
    return submit()
  })
}

module.exports = { list, answer, pendingFor, mirror }
