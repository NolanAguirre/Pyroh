const config = require('../config')
const Harness = require('../harness/Harness')
const sessionStore = require('../store/sessionStore')
const { getUiSettings } = require('../store/uiSettings')
const workspaceStore = require('../store/workspaceStore')
const registry = require('../registry')
const { sessionModel } = require('../prompt/context')
const { evaluatePrompt } = require('../prompt/rewrite')
const { highlightsFor } = require('../prompt/conditions')
const { userPrompt } = require('../prompt/provenance')
const { appliedPromptIds, appliedKanbanReferences } = require('../prompt/inclusions')
const { actionsFromConditions, prependNotesWithProvenance } = require('../prompt/actions')
const { INPUT_COMMANDS, parseInputCommand } = require('../prompt/triggers')

const evaluatePromptRoute = async (req, res) => {
  try {
    const body = req.body || {}
    if (typeof body.prompt !== 'string') return res.status(400).json({ error: 'prompt must be a string' })
    for (const key of ['mode', 'provider', 'model', 'targetMode']) {
      if (body[key] != null && (typeof body[key] !== 'string' || !body[key].trim())) {
        return res.status(400).json({ error: `${key} must be a nonempty string` })
      }
    }
    if (body.steering != null && typeof body.steering !== 'boolean') {
      return res.status(400).json({ error: 'steering must be a boolean' })
    }
    const session = sessionStore.loadSession(req.params.id, config.writeDir)
    if (!session) return res.status(404).json({ error: 'session not found' })
    const stripped = require('../prompt/automations').stripPrompt(userPrompt(body.prompt), { messageType: 'user', writeDir: config.writeDir })
    const originalOffset = (offset, end = false) => {
      let removed = 0
      for (const range of stripped.removals || []) {
        const boundary = range.start - removed
        if (offset < boundary || (end && offset === boundary)) break
        removed += range.end - range.start
      }
      return offset + removed
    }
    const automationMatches = stripped.matches.map(match => ({ id: match.ruleId, start: match.start, end: match.end }))
    const command = parseInputCommand(stripped.prompt.text)
    if (command) {
      const entry = INPUT_COMMANDS.find(entry => entry.type === command.type)
      return res.json({ prompt: stripped.prompt.text, automationMatches, highlights: [], triggered: [{
        id: command.type, label: entry.label, description: entry.description, effect: 'command', matches: [],
      }] })
    }
    if (!stripped.prompt.text.trim()) return res.json({ prompt: '', triggered: [], highlights: [], automationMatches })
    const workspace = registry.sessionWorkspace(session)
    const selected = registry.requireMode(workspace, body.mode || Harness.replyMode(session), { provider: session.provider })
    const continuation = selected.interaction === 'continuation'
    const fork = selected.interaction === 'fork'
    const spawning = !fork && (continuation || (selected.newSession && !Harness.repliesInPlace(session, selected)))
    const keepSource = selected.id === 'new-chat'
    const provider = spawning && !keepSource ? body.provider || session.provider : session.provider
    // A moved chat keeps replying in the source session's mode on its new provider.
    const entry = continuation
      ? registry.requireMode(workspace, body.targetMode || 'agent', { provider })
      : selected.interaction === 'transfer'
        ? registry.requireMode(workspace, Harness.replyMode(session), { provider })
        : selected
    const compacting = require('../harness/compaction').due(session)
    const first = !fork && (compacting || (!body.steering && (spawning || (!session.fork && !session.providerAgentId))))
    const sameConversation = !spawning || fork || selected.interaction === 'transfer'
    const textOnly = Array.isArray(entry.turnOverrides?.tools) && entry.turnOverrides.tools.length === 0
    const canUseDiagrams = sameConversation && !textOnly && !session.internalRole && !session.internalReadOnly
      && !session.epicBlockerCouncil && Boolean(session.workspaceId && config.harnessMcpUrl)
    const context = {
      baseMode: entry.base || entry.id,
      internalRole: session.internalRole,
      memoryAllowed: !session.epicBlockerCouncil && !session.internalReadOnly && !session.epicJob
        && registry.toolsFor(workspace, { mode: entry.id, provider }).includes('create_memory'),
      memoryInput: require('../harness/directMemory').requestText(stripped.prompt),
      diagramHistory: canUseDiagrams && await require('../prompt/diagramTranscript').previewHistory(session, config.writeDir),
      diagramInput: body.prompt,
      selectedMcpIds: canUseDiagrams ? session.mcpSelection?.ids?.filter(id => id === 'harness:diagrams') : [],
      provider,
      model: spawning && !keepSource ? body.model || (provider === session.provider ? sessionModel(session) : undefined) : sessionModel(session),
      mode: entry.id,
      first,
      terse: Boolean(entry.terse),
      appliedPromptIds: spawning || compacting ? [] : appliedPromptIds(session, config.writeDir),
      appliedKanbanReferences: spawning || compacting ? [] : appliedKanbanReferences(session, config.writeDir),
      textOnly,
      workspaceId: session.workspaceId,
      cwd: workspaceStore.resolveSessionCwd(session, config.writeDir),
      messageType: 'user',
      triggerText: body.prompt,
    }
    // Evaluate rewrites without starting agents, allocating ids, or attaching tools.
    const result = await evaluatePrompt(stripped.prompt, { ...context, preview: true })
    const fired = actionsFromConditions(result.triggered)
    const preview = await prependNotesWithProvenance(fired, { ...session, ...context }, result.prompt, { preview: true, context })
    // Feedback shows changes from the default; prompt assembly still uses every applied condition.
    const showPluginDisabledPrompts = result.triggered.some(entry => entry.disabledByPlugin)
      && getUiSettings(config.writeDir).showPluginDisabledPrompts
    const triggered = result.triggered.filter(entry => {
      if (entry.disabledByPlugin) return showPluginDisabledPrompts
      return entry.effect === 'excluded' || (entry.effect === 'applied') !== entry.defaultOn
    })
      .map(entry => ({ ...entry, matches: entry.matches.map(match => ({
        start: originalOffset(match.start), end: originalOffset(match.end, true),
      })) }))
    return res.json({ prompt: preview.text, triggered, highlights: highlightsFor(triggered), automationMatches })
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message || String(err) })
  }
}

module.exports = evaluatePromptRoute
