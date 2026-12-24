const config = require('../config')
const Harness = require('../harness/Harness')
const sessionStore = require('../store/sessionStore')
const imageStore = require('../store/imageStore')
const registry = require('../registry')
const { INPUT_COMMANDS, parseInputCommand } = require('../prompt/triggers')
const { executeInputCommand } = require('../harness/inputCommands')
const { correctText } = require('../spellcheck')
const automations = require('../store/promptAutomations')
const { userPrompt } = require('../prompt/provenance')

const fail = (message, status = 400) => Object.assign(new Error(message), { status })

// Shared by the original HTTP routes and durable background submissions.
const inputCommand = async (sessionId, { prompt, images, promptProvenance } = {}) => {
  const command = parseInputCommand(prompt)
  if (!command) return null
  if (images !== undefined && (!Array.isArray(images) || images.length)) throw fail('local commands do not accept images')
  const at = new Date().toISOString()
  try {
    const session = sessionStore.loadSession(sessionId, config.writeDir)
    if (!session) throw fail('session not found', 404)
    return { status: 200, body: await executeInputCommand({ session, prompt, command, at, promptProvenance }) }
  } catch (err) {
    if (!err.status) err.status = err.httpStatus || 500
    throw err
  }
}

const startRun = async (sessionId, requested, { prompt, images, provider, model, codex, grok, claude, targetMode, runAfterSessionId, forkRetryKey, promptProvenance, kanbanTask }) => {
  const session = sessionStore.loadSession(sessionId, config.writeDir)
  if (!session) throw fail('session not found', 404)
  const mode = requested || Harness.replyMode(session)
  const entry = registry.requireMode(registry.sessionWorkspace(session), mode, { provider: session.provider })
  const inPlace = Harness.repliesInPlace(session, entry)
  if (prompt != null && typeof prompt !== 'string') throw fail('prompt must be a string')
  if (!prompt && !images.length && (inPlace || !entry.promptOptional)) throw fail('prompt is required')
  if (kanbanTask !== undefined) {
    const { UUID } = require('../harness/epicPlan')
    if (mode !== 'agent' || runAfterSessionId || session.parentRunId || session.epicJob ||
        ![kanbanTask?.boardId, kanbanTask?.itemId].every(id => typeof id === 'string' && UUID.test(id))) {
      throw fail('Invalid Kanban task launch')
    }
    kanbanTask = { boardId: kanbanTask.boardId, itemId: kanbanTask.itemId }
  }
  try {
    const corrected = promptProvenance?.speechToText && !runAfterSessionId ? prompt : await correctText(prompt)
    const run = await Harness.run(sessionId, {
      prompt: corrected, images, promptProvenance: typeof prompt === 'string' ? { ...userPrompt(corrected, prompt), speechToText: promptProvenance?.speechToText === true, triggerText: promptProvenance?.triggerText ?? prompt, promptAutomationId: promptProvenance?.promptAutomationId, promptAutomationsParsed: true } : undefined, mode, provider, model, codex, grok, claude, targetMode, runAfterSessionId, forkRetryKey,
    }, kanbanTask)
    if (run && run.queued) return { status: 202, body: { session: run.session } }
    if (entry.pipeline) return { status: 202, body: run }
    return { status: 202, body: { run, ...(run.sessionId && run.sessionId !== sessionId
      ? { session: sessionStore.loadSession(run.sessionId, config.writeDir) } : {}) } }
  } catch (err) {
    if (!err.status) err.status = String(err.message || err).includes('not found') ? 404 : 400
    throw err
  }
}

const execute = async (sessionId, action, body = {}) => {
  if (body.speechToText !== undefined && typeof body.speechToText !== 'boolean') throw fail('speechToText must be a boolean')
  if (typeof body.prompt === 'string') {
    const prepared = automations.prepare(sessionId, { ...userPrompt(body.prompt), speechToText: body.speechToText === true }, config.writeDir)
    body = { ...body, prompt: prepared.prompt.text, promptProvenance: prepared.prompt }
    if (prepared.stripped && !body.prompt.trim() && !body.images?.length) {
      const session = sessionStore.loadSession(sessionId, config.writeDir)
      if (!session) throw fail('session not found', 404)
      if (!prepared.prompt.promptAutomationId) return { status: 200, body: { automation: { status: 'skipped' } } }
      if (action === 'queue') {
        const message = await Harness.queue(sessionId, { prompt: '', images: [], promptProvenance: prepared.prompt, mode: body.mode })
        return { status: 202, body: { message } }
      }
      if (action === 'steer') {
        const run = sessionStore.listRuns(sessionId, config.writeDir).findLast(run => run.status === 'running' && !run.endedAt)
        if (!run) throw fail('session has no running turn', 409)
        automations.replayStart(prepared.prompt.promptAutomationId, sessionId, run.id, config.writeDir)
        return { status: 202, body: { automation: { id: prepared.prompt.promptAutomationId, sessionId, runId: run.id, status: 'scheduled' } } }
      }
      return { status: 200, body: await require('../harness/inputCommands').writeReply(session, '',
        '', 'prompt-automation', prepared.prompt) }
    }
  }
  const command = await inputCommand(sessionId, body)
  if (command) return command
  if (action === 'commands') throw fail(`Expected command: ${INPUT_COMMANDS.map(command => command.usage).join(', ')}`)
  body = { ...body, images: imageStore.normalizeImages(sessionId, body.images, config.writeDir) }
  if (['run', 'plan', 'decompose'].includes(action)) {
    return startRun(sessionId, action === 'run' ? body.mode : action, body)
  }
  const { prompt, mode, images, promptProvenance } = body
  if (prompt != null && typeof prompt !== 'string') throw fail('prompt must be a string')
  if (action === 'resume') {
    const corrected = promptProvenance?.speechToText ? prompt : await correctText(prompt)
    const result = Harness.resume(sessionId, { prompt: corrected, mode, images,
      promptProvenance: typeof prompt === 'string' ? { ...userPrompt(corrected, prompt), speechToText: promptProvenance?.speechToText === true, triggerText: promptProvenance?.triggerText ?? prompt, promptAutomationId: promptProvenance?.promptAutomationId, promptAutomationsParsed: true } : undefined })
    return { status: 202, body: result && Object.hasOwn(result, 'resume') ? result : { run: result } }
  }
  if (!prompt?.trim() && !images.length) throw fail('prompt is required')
  if (action === 'steer') {
    const corrected = promptProvenance?.speechToText ? prompt : await correctText(prompt || '', { first: false })
    return { status: 202, body: { steer: await Harness.steer(sessionId, corrected, { images, promptProvenance: { ...userPrompt(corrected, prompt || ''), speechToText: promptProvenance?.speechToText === true, triggerText: promptProvenance?.triggerText ?? prompt, promptAutomationId: promptProvenance?.promptAutomationId, promptAutomationsParsed: true } }) } }
  }
  if (action === 'queue') {
    if (mode != null && typeof mode !== 'string') throw fail('mode must be a string')
    const corrected = promptProvenance?.speechToText ? prompt : await correctText(prompt || '')
    const message = await Harness.queue(sessionId, { prompt: corrected, images, promptProvenance: { ...userPrompt(corrected, prompt || ''), speechToText: promptProvenance?.speechToText === true, triggerText: promptProvenance?.triggerText ?? prompt, promptAutomationId: promptProvenance?.promptAutomationId, promptAutomationsParsed: true }, mode })
    return { status: 202, body: { message } }
  }
  throw fail('unknown submission action')
}

module.exports = { execute, inputCommand }
