const path = require('node:path')
const { createHash } = require('node:crypto')
const config = require('../config')
const paths = require('../store/paths')
const store = require('../store/sessionStore')
const locks = require('../store/sessionLock')
const { readJson, writeJson } = require('../store/jsonFile')
const { withRecord } = require('./spawnRecord')

// Opt-in completion receipts are session-scoped, so rerunning a completion
// hook in a later turn cannot create another coordinator. Ordinary new-chat
// continuations retain their existing behavior.
const continueOnce = (sourceSessionId, prompt, target, images, { retryKey, runId }) => {
  if (typeof retryKey !== 'string' || !retryKey.trim() || retryKey.length > 256) throw new Error('Completion retryKey is required (1–256 characters)')
  if (typeof runId !== 'string' || !store.loadRun(sourceSessionId, runId, config.writeDir)) throw new Error('Completion requires an existing source run')
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Completion prompt is required')
  const owned = !locks.holds(sourceSessionId, config.writeDir)
  const lock = locks.acquire(sourceSessionId, config.writeDir)
  try {
    const Harness = require('./Harness')
    const source = store.loadSession(sourceSessionId, config.writeDir)
    if (source.parentRunId || source.continuationSource) throw new Error('Completion handoffs require an original top-level session')
    const key = createHash('sha256').update(retryKey).digest('hex')
    const file = path.join(paths.sessionDir(sourceSessionId, config.writeDir), 'continuations', `${key}.json`)
    let receipt = readJson(file)
    const save = (patch) => {
      receipt = { ...receipt, ...patch }
      writeJson(file, receipt)
    }
    if (!receipt) {
      const next = Harness.resolveNewChatTarget(source, target)
      const attachments = require('../store/imageStore').normalizeImages(sourceSessionId, images, config.writeDir)
      require('../agents/images').assertProviderImages(next.provider, attachments)
      save({ retryKey, sourceRunId: runId, prompt, target: next, images: attachments, state: 'pending' })
    }
    const track = () => {
      const handoff = { handoffSessionId: receipt.handoffSessionId, handoffRunId: receipt.handoffRunId || null }
      for (const id of new Set([receipt.sourceRunId, runId])) store.updateRun(sourceSessionId, id, handoff, config.writeDir)
    }
    // The store derives a stable ID from this source and key. A crash between
    // creating the session and saving its ID cannot leave an extra session.
    const created = receipt.handoffSessionId
      ? store.loadSession(receipt.handoffSessionId, config.writeDir)
      : store.createSession({
        workspaceId: source.workspaceId || require('../store/workspaceStore').findWorkspaceByCwd(source.cwd, config.writeDir)?.id,
        ...receipt.target,
        continuationSource: { sessionId: sourceSessionId, retryKey },
      }, config.writeDir)
    if (!created) throw new Error('Completion target is missing; refusing to create a replacement session')
    save({ handoffSessionId: created.id })
    track()
    const session = created.mode === receipt.target.mode ? created
      : store.updateSession(created.id, { mode: receipt.target.mode }, config.writeDir)
    // Recover the gap between createRun and onPrepared without sending twice.
    const runs = store.listRuns(session.id, config.writeDir)
    const previous = runs.at(-1)
    if (!previous && receipt.handoffRunId) throw new Error('Completion run is missing; refusing to launch replacement work')
    if (previous && previous.id !== receipt.handoffRunId) save({ handoffRunId: previous.id })
    const complete = (run) => {
      save({ state: 'started', handoffRunId: run.id, error: null })
      track()
      return { session: store.loadSession(session.id, config.writeDir), run }
    }
    if (previous && (receipt.state === 'started' || previous.pid || previous.providerRunId || previous.receiptRecovered)) return complete(previous)

    // Inspect the launch receipt under its own lock. A lost success reply is
    // success; an uncertain launch is never silently retried.
    const spawn = readJson(path.join(paths.sessionDir(session.id, config.writeDir), 'spawn-request.json'))
    if (previous && spawn?.args?.[3] === previous.id) {
      const launched = withRecord(spawn, (current, saveSpawn) => {
        if (current?.requestId !== spawn.requestId) throw new Error('Completion launch receipt changed; retry after inspecting the target session')
        if (current.reply?.ok) return true
        if (current.state === 'launching') throw new Error(`Completion launch is uncertain; inspect session ${session.id} before retrying`)
        if (current.state === 'pending') {
          if (locks.ownerAlive(current.owner)) throw new Error(`Completion launch is still pending for session ${session.id}`)
          saveSpawn({ ...current, state: 'cancelled' })
        } else if (!['failed', 'cancelled'].includes(current.state)) {
          throw new Error(`Unknown completion launch state for session ${session.id}`)
        }
        return false
      })
      if (launched) return complete(previous)
    } else if (previous?.endedAt && previous.status !== 'interrupted') {
      return complete(previous)
    }

    // A definite failure retries only the start, in the same fresh session.
    // spawnRun owns the target lock and recovers any abandoned run first.
    try {
      const run = Harness.spawnRun(session.id, receipt.target.mode === 'plan' ? 'plan' : 'run', {
        mode: receipt.target.mode, prompt: receipt.prompt, images: receipt.images, autoName: true,
        onPrepared: (run) => {
          save({ state: 'starting', handoffRunId: run.id, error: null })
          track()
        },
      })
      return complete(run)
    } catch (error) {
      save({ error: error.message })
      throw error
    }
  } finally { if (owned) lock.release() }
}

module.exports = { continueOnce }
