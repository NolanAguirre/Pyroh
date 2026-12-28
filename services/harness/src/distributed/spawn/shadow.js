const path = require('node:path')
const config = require('../../config')
const store = require('../../store/sessionStore')
const locks = require('../../store/sessionLock')
const { readJson, writeJson } = require('../../store/jsonFile')
const { validateContract } = require('../contracts')
const { load } = require('../flag')

const recordFile = commandId => path.join(config.writeDir, 'distributed', 'spawn', validateContract('uuid', commandId) + '.json')
const terminal = state => ['rejected', 'expired', 'cancelled'].includes(state)
const isShadow = session => Boolean(session?.childKind === 'delegation' && session.parentSessionId &&
  session.parentRunId && session.remote?.peerId && session.remote.alias && session.remote.commandId)

const description = (session, child, run) => {
  if (!isShadow(session) || session.delegationDetached || run?.endedAt) return
  const { remote } = session
  const done = Boolean(child.error || terminal(remote.state))
  return { remote, done, state: child.error ? 'error' : remote.state,
    latestRunId: child.runId, mode: session.mode, error: child.error || null }
}

const withShadow = (session, update) => require('../../harness/delegation').withChildRecord(session, (child, save) => {
  const lock = locks.acquire(session.id, config.writeDir, { exclusive: true })
  try {
    const current = store.loadSession(session.id, config.writeDir)
    if (!isShadow(current) || current.remote.commandId !== session.remote.commandId ||
        current.parentSessionId !== child.parentSessionId || current.parentRunId !== child.parentRunId) return false
    return update(current, child, save)
  } finally { lock.release() }
})

const transition = (session, child, save, state, reason) => {
  if (terminal(session.remote.state)) return
  if (state === 'rejected' || state === 'expired') {
    const error = 'Remote spawn ' + state + ': ' + reason
    if (child.error !== error) {
      child.error = error
      save()
    }
  }
  if (state !== session.remote.state) {
    store.updateSession(session.id, { remote: { ...session.remote, state } }, config.writeDir)
  }
}

const eventState = (event, remote, runId) => {
  const { payload } = event
  if (event.type === 'command_outcome') {
    if (payload.commandId !== remote.commandId) return
    // Applied acknowledges the launch. Only a completion supplies a result.
    return payload.outcome === 'applied' ? 'executing' : payload.outcome
  }
  if (payload.runId ? payload.runId !== runId : event.causationId !== remote.commandId) return
  if (payload.state === 'queued') return 'accepted'
  if (['executing', 'waiting'].includes(payload.state)) return 'executing'
  if (payload.state === 'cancelled') return 'cancelled'
}

const handleEvent = (event, { ownerPeerId, sessionId, eventId }) => {
  const { identities } = load('runtime').services()
  const mapping = identities.resolveEntity(sessionId)
  if (mapping?.kind !== 'session' || mapping.originPeerId !== ownerPeerId) return false
  const session = store.loadSession(mapping.localId, config.writeDir)
  if (!isShadow(session) || session.remote.peerId !== ownerPeerId) return false
  return withShadow(session, (current, child, save) => {
    const file = recordFile(current.remote.commandId)
    const previous = readJson(file)
    if (previous?.eventId === eventId || BigInt(previous?.sequence || '0') >= BigInt(event.sequence)) return
    const run = identities.findEntity({ kind: 'run', localId: child.runId, originPeerId: ownerPeerId })
    if (!run) return false
    const state = eventState(event, current.remote, run.distributedId)
    if (!state) return
    // Both projections are idempotent. Save the cursor last so a crash
    // between files repairs the missing write on replay of the same event.
    transition(current, child, save, state, event.payload.reason)
    writeJson(file, { eventId, sequence: event.sequence })
  })
}

const register = peers => {
  peers.registerHandler('event:command_outcome', handleEvent)
  peers.registerHandler('event:session_state', handleEvent)
}

module.exports = { recordFile, isShadow, description, withShadow, transition, register }
