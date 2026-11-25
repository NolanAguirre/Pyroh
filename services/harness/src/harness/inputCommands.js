const config = require('../config')
const sessionStore = require('../store/sessionStore')
const sessionLock = require('../store/sessionLock')
const eventLog = require('../store/eventLog')
const checkpointStore = require('../store/checkpointStore')
const { inputCommandHelp } = require('../prompt/triggers')
const analytics = require('../analytics/client')

// Local replies use the same saved runs and normalized events as agent turns.
const writeReply = async (session, prompt, reply, localCommand = 'help', promptProvenance) => {
  const writeDir = config.writeDir
  const lock = sessionLock.acquire(session.id, writeDir, { exclusive: true })
  let run
  try {
    sessionStore.recoverSession(session.id, writeDir)
    // Capture analysis before creating its own local run.
    const text = typeof reply === 'function' ? await reply() : reply
    run = sessionStore.createRun(session.id, { mode: 'agent', prompt, localCommand, promptProvenance }, writeDir)
    eventLog.append(session.id, { type: 'text', runId: run.id, itemId: `${run.id}:reply`, text }, writeDir)
    const endedAt = Date.now()
    const usage = sessionStore.emptyTotals().tokens
    const durationMs = endedAt - run.startedAt
    eventLog.append(session.id, {
      type: 'result', runId: run.id, status: 'completed', result: text, usage, durationMs,
    }, writeDir)
    const completed = sessionStore.updateRun(session.id, run.id, {
      status: 'completed', result: text, endedAt, durationMs, usage,
    }, writeDir)
    const updated = sessionStore.updateSession(session.id, {}, writeDir)
    return { run: completed, session: updated }
  } catch (err) {
    if (run) sessionStore.updateRun(session.id, run.id, {
      status: 'error', error: err.message, endedAt: Date.now(),
    }, writeDir)
    throw err
  } finally {
    lock.release()
  }
}

const handlers = {
  help: ({ session, prompt, promptProvenance }) => writeReply(session, prompt, inputCommandHelp(), 'help', promptProvenance),
  'analyze-subagent': ({ session, prompt, command, promptProvenance }) => writeReply(session, prompt,
    async () => (await analytics.analyzeSubagents(session.id, command.assumptions)).report, 'analyze-subagent', promptProvenance),
  'create-checkpoint': async ({ session, command, at, prompt, promptProvenance }) => {
    const checkpoint = checkpointStore.create({ name: command.name, sessionId: session.id, at })
    if (promptProvenance?.promptAutomationId) await writeReply(session, prompt, `Created checkpoint "${checkpoint.name}".`, 'create-checkpoint', promptProvenance)
    return { checkpoint, message: `Created checkpoint "${checkpoint.name}".` }
  },
}

const executeInputCommand = async ({ session, prompt, command, at, promptProvenance }) => {
  const handler = handlers[command.type]
  if (!handler) throw Object.assign(new Error(`Unknown command: ${command.type}`), { status: 400 })
  return { command: command.type, ...await handler({ session, prompt, command, at, promptProvenance }) }
}

module.exports = { executeInputCommand, writeReply }
