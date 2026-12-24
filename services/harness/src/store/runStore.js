const fs = require('fs')
const path = require('path')
const paths = require('./paths')
const runIndexStore = require('./runIndexStore')
const chatInteractionStore = require('./chatInteractionStore')
const { readJson, readJsonAsync } = require('./jsonFile')
const { genId, loadSession } = require('./sessionRecord')
const { writePromptFile, persistRecordPrompt, readRecordPrompt, readRecordPromptAsync } = require('./recordPrompt')
const { isDelegatedChild, detachDelegation } = require('./delegationBoundary')
const { writeRun } = require('./runLifecycle')
const { recoverNativeOutbox } = require('../distributed/storage/native')

const validateSpawnBatchDelivery = (sessionId, delivery, writeDir) => {
  if (!delivery) return
  const returnMode = delivery.returnMode ?? 'results'
  const ids = delivery.resultIds
  if (!['results', 'completion'].includes(returnMode) ||
    typeof delivery.batchId !== 'string' || !delivery.batchId ||
    !Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
    ids.some(id => typeof id !== 'string' || !id) || (returnMode === 'completion' && !delivery.spawnBatchId)) {
    throw new Error('Invalid automatic spawn batch delivery')
  }
  const runs = listRuns(sessionId, writeDir)
  const states = runs.map(run => readJson(path.join(paths.sessionDir(sessionId, writeDir), 'delegation', `${run.id}.json`)))
  const detachedReturn = child => child?.sessionId && loadSession(child.sessionId, writeDir)?.delegationDetached?.suppressReturn
  const pendingResult = child => child && child.childKind !== 'workflow' &&
    (child.returnMode ?? 'results') === returnMode &&
    (returnMode === 'completion' || child.dontReturn !== true) && !detachedReturn(child) &&
    child.result?.done && child.result.resultId === child.resultId && child.delivery?.status === 'pending' &&
    (child.delivery.returnMode === undefined || child.delivery.returnMode === returnMode)
  if (runs.some(run => run.delegationDelivery && (
    run.delegationDelivery.batchId === delivery.batchId ||
    (delivery.spawnBatchId && run.delegationDelivery.spawnBatchId === delivery.spawnBatchId) ||
    run.delegationDelivery.resultIds?.some(id => ids.includes(id))))) {
    throw new Error('Invalid automatic spawn batch delivery')
  }
  if (!delivery.spawnBatchId) {
    const members = states.filter(state => state && !state.cancelledAt)
      .flatMap(state => Object.values(state.children || {}))
      .filter(child => ids.includes(child.resultId))
    if (members.length !== ids.length || new Set(members.map(child => child.resultId)).size !== ids.length ||
      members.some(child => child.spawnBatchId || !pendingResult(child))) {
      throw new Error('Invalid automatic child result delivery')
    }
    return
  }
  const state = states.find(item => item?.spawnBatches?.[delivery.spawnBatchId])
  const batch = state?.spawnBatches?.[delivery.spawnBatchId]
  const members = Array.isArray(batch?.childKeys) ? batch.childKeys.map(key => state.children?.[key]) : []
  const pending = members.filter(child => (returnMode === 'completion' || child?.dontReturn !== true) && child?.delivery?.status === 'pending')
  if (!batch || batch.id !== delivery.spawnBatchId || (batch.returnMode ?? 'results') !== returnMode ||
    state.cancelledAt || !members.length || new Set(batch.childKeys).size !== members.length ||
    members.some(child => !child?.terminalAt || child.spawnBatchId !== batch.id || (child.returnMode ?? 'results') !== returnMode) ||
    ids.length !== pending.length || (returnMode === 'completion' && pending.length !== members.length) ||
    pending.some(child => !pendingResult(child) || !ids.includes(child.resultId)) ||
    ids.some(id => !pending.some(child => child.resultId === id))) {
    throw new Error('Invalid automatic spawn batch delivery')
  }
}

const createRun = (sessionId, { mode, prompt, images, promptProvenance, rewriteInput, handoff, plugin, delegationEligible, delegationDelivery, queuedMessage, localCommand, userSentAt }, writeDir) => {
  const prepared = require('./promptAutomations').prepare(sessionId, require('../prompt/provenance').supplied(prompt, promptProvenance), writeDir)
  prompt = prepared.prompt.text
  promptProvenance = prepared.prompt
  let session = loadSession(sessionId, writeDir)
  validateSpawnBatchDelivery(sessionId, delegationDelivery, writeDir)
  if (isDelegatedChild(session) && !localCommand && !queuedMessage?.mcpSourceRunId) {
    const runs = listRuns(sessionId, writeDir).filter(run => !run.localCommand)
    if (runs.length && !delegationDelivery) {
      session = detachDelegation(session, runs, writeDir)
    } else if (runs.length) {
      const results = runs.flatMap(run => {
        const state = readJson(path.join(paths.sessionDir(sessionId, writeDir), 'delegation', `${run.id}.json`))
        return state && !state.cancelledAt ? Object.values(state.children || {}) : []
      })
      const automaticContinuation = !session.stopRequestedAt && session.status !== 'stopped' &&
        typeof delegationDelivery?.batchId === 'string' && delegationDelivery.batchId &&
        Array.isArray(delegationDelivery.resultIds) && delegationDelivery.resultIds.length > 0 &&
        delegationDelivery.resultIds.every(id => typeof id === 'string' && id &&
          results.some(child => (child.returnMode ?? 'results') === (delegationDelivery.returnMode ?? 'results') &&
            ((delegationDelivery.returnMode ?? 'results') === 'completion' || child.dontReturn !== true) &&
            child.resultId === id && child.result?.done && child.delivery?.status === 'pending') &&
          !runs.some(run => run.delegationDelivery?.resultIds?.includes(id)))
      if (!automaticContinuation) throw new Error('Invalid automatic child result delivery')
    }
  }
  const ancestry = session ? {
    parentSessionId: session.parentSessionId,
    ...(session.parentRunId ? { parentRunId: session.parentRunId } : {}),
    rootSessionId: session.rootSessionId,
    lineage: session.lineage,
    depth: session.depth,
  } : {}
  const id = genId('r')
  const file = paths.runFile(sessionId, id, writeDir)
  const startedAt = Date.now()
  const interactionAt = userSentAt !== undefined ? userSentAt : (!queuedMessage && chatInteractionStore.isUserMessage({
    prompt, images, promptProvenance, handoff, delegationDelivery, localCommand,
  }) ? startedAt : null)
  const run = persistRecordPrompt(file, {
    id,
    sessionId,
    ...ancestry,
    mode,
    prompt,
    ...(images?.length ? { images } : {}),
    ...(promptProvenance ? { promptProvenance: require('../prompt/provenance').supplied(prompt, promptProvenance) } : {}),
    ...(rewriteInput != null ? { rewriteInput } : {}),
    ...(localCommand ? { localCommand } : {}),
    ...(handoff ? { handoff } : {}),
    ...(plugin ? { plugin } : {}),
    ...(delegationEligible === false ? { delegationEligible: false } : {}),
    ...(delegationDelivery ? { delegationDelivery: { ...delegationDelivery, returnMode: delegationDelivery.returnMode ?? 'results' } } : {}),
    ...(queuedMessage ? { queuedMessage } : {}),
    status: 'running',
    pid: null,
    startedAt,
    userSentAt: interactionAt,
    endedAt: null,
    durationMs: 0,
    usage: null,
    result: null,
    error: null,
  })
  writeRun(file, run, writeDir)
  if (interactionAt) chatInteractionStore.recordUser(sessionId, interactionAt, writeDir)
  runIndexStore.recordRun(run, loadSession(sessionId, writeDir), writeDir, file)
  return run
}

const loadRun = (sessionId, runId, writeDir) => {
  const file = paths.runFile(sessionId, runId, writeDir)
  return recoverNativeOutbox({ file, record: readJson(file, null), writeDir, kind: 'run' })
}

const listRuns = (sessionId, writeDir) => {
  const dir = paths.runsDir(sessionId, writeDir)
  let names
  try {
    names = fs.readdirSync(dir)
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
  const runs = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const file = path.join(dir, name)
    const run = readJson(file, null)
    if (!run) continue
    let prompt = null
    try {
      prompt = readRecordPrompt(run, file)
    } catch {
      prompt = null
    }
    runs.push(prompt == null ? run : { ...run, prompt })
  }
  runs.sort((a, b) => a.startedAt - b.startedAt)
  return runs
}

const listRunsAsync = async (sessionId, writeDir) => {
  const dir = paths.runsDir(sessionId, writeDir)
  let names
  try {
    names = await fs.promises.readdir(dir)
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
  const runs = (await Promise.all(names.filter((name) => name.endsWith('.json')).map(async (name) => {
    const file = path.join(dir, name)
    const run = await readJsonAsync(file, null)
    if (!run) return null
    const prompt = await readRecordPromptAsync(run, file).catch(() => null)
    return prompt == null ? run : { ...run, prompt }
  }))).filter(Boolean)
  runs.sort((a, b) => a.startedAt - b.startedAt)
  return runs
}

const updateRun = (sessionId, runId, patch, writeDir) => {
  const run = loadRun(sessionId, runId, writeDir)
  if (!run) throw new Error(`run not found: ${runId}`)
  const file = paths.runFile(sessionId, runId, writeDir)
  const next = writeRun(file, persistRecordPrompt(file, { ...run, ...patch }), writeDir)
  runIndexStore.recordRun(next, loadSession(sessionId, writeDir), writeDir, file)
  return next
}

const readRunPrompt = (sessionId, runId, writeDir) => {
  const file = paths.runFile(sessionId, runId, writeDir)
  return readRecordPrompt(loadRun(sessionId, runId, writeDir), file)
}

const writeRunPrompt = (sessionId, runId, text, writeDir) => {
  const run = loadRun(sessionId, runId, writeDir)
  if (!run) throw new Error(`run not found: ${runId}`)
  const file = paths.runFile(sessionId, runId, writeDir)
  if (!run.promptFile) return updateRun(sessionId, runId, { prompt: text }, writeDir)
  const promptPath = path.isAbsolute(run.promptFile) ? run.promptFile : path.join(path.dirname(file), run.promptFile)
  writePromptFile(promptPath, text)
  return run
}

module.exports = {
  createRun,
  loadRun,
  listRuns,
  listRunsAsync,
  updateRun,
  readRunPrompt,
  writeRunPrompt,
}
