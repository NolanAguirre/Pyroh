const config = require('../config')
const prompts = require('../prompts')
const { sessionContext } = require('./context')
const provenance = require('./provenance')
const { evaluateConditions } = require('./conditions')
const directMemory = require('../harness/directMemory')

// Server-side effects for triggers found by `findTriggers`, keyed by trigger
// id. mcpServers(session) returns { name, url } entries; prepend() resolves to
// a note placed before the prompt. Either may be omitted.
const PREFETCH_COUNT = 10
const PREFETCH_TIMEOUT_MS = 3000

const devIdRoute = (session) => [session.workspaceId, session.id].map(encodeURIComponent).join('/')

// Pre-issues ids so the agent rarely needs the MCP tool. Any failure yields
// 'none' and the agent falls back to get_dev_ids.
const prefetchDevIds = async (session) => {
  try {
    // dir lets mcpdevid reserve ids already in the workspace source before issuing.
    const query = new URLSearchParams({ count: String(PREFETCH_COUNT), ...(session.cwd ? { dir: session.cwd } : {}) })
    const res = await fetch(`${config.devIdMcpUrl}/ids/${devIdRoute(session)}?${query}`, {
      method: 'POST',
      signal: AbortSignal.timeout(PREFETCH_TIMEOUT_MS),
    })
    if (!res.ok) return 'none'
    const ids = await res.json()
    return Array.isArray(ids) && ids.length ? ids.join(', ') : 'none'
  } catch {
    return 'none'
  }
}

const instructionAction = id => {
  const prepend = (session, context = sessionContext(session)) => prompts.render(id, {}, session.provider, context)
  return { prepend, preview: prepend }
}

const actions = {
  kanbanIds: {
    sections: (session, context, prompt, options) => require('./kanbanReferences').expandKanbanIds(session, context, prompt, options),
  },
  kanbanReferences: {
    sections: (session, context, prompt, options) => require('./kanbanReferences').expandKanbanReferences(session, context, prompt, options),
  },
  diagrams: instructionAction('diagrams'),
  addMemory: {
    ...instructionAction('addMemory'),
    prepend: async (session, context) => {
      if (!context.memoryInput || !directMemory.availableFor(context)) return null
      try {
        await directMemory.enable(session, context.signal)
      } catch {
        context.signal?.throwIfAborted()
        return 'Harness could not enable direct memory tools. Tell the user the requested memory change was not made. Do not use another write path.'
      }
      return prompts.render('addMemory', {}, session.provider, context)
    },
  },
  newWorkspace: instructionAction('newWorkspace'),
  toolkitTerminology: instructionAction('toolkitTerminology'),
  makefileRules: instructionAction('makefileRules'),
  makefileConventions: instructionAction('makefileConventions'),
  bootstrapServices: instructionAction('bootstrapServices'),
  devIds: {
    // Preview describes the instructions without reserving ids on each keystroke.
    preview: (session, context = sessionContext(session)) => prompts.render('devIds', { ids: 'none' }, session.provider, context),
    prepend: async (session, context = sessionContext(session)) => {
      if (!config.devIdMcpUrl || !session.workspaceId) return null
      return prompts.render('devIds', { ids: await prefetchDevIds(session) }, session.provider, context)
    },
  },
}

// Each fired trigger id once, in match order, with its action.
const firedActions = (matches, provider, context = {}) => [...new Set(matches.map((match) => match.id))]
  .filter(id => prompts.appliesTo(id, provider, context))
  .map((id) => actions[id])
  .filter(Boolean)

const actionsFromConditions = evaluated => evaluated
  .filter(entry => entry.target === 'action' && entry.effect === 'applied')
  .filter(entry => entry.id !== 'newWorkspace' || evaluated.some(item => item.serviceId === 'harness:operations' && item.effect === 'applied'))
  .filter(entry => entry.id !== 'diagrams' || evaluated.some(item => item.serviceId === 'harness:diagrams' && item.effect === 'applied'))
  .filter(entry => entry.id !== 'addMemory' || evaluated.some(item => item.serviceId === 'harness:memory' && item.effect === 'applied'))
  .filter(entry => entry.id !== 'devIds' || evaluated.some(item => item.serviceId === 'harness:dev-ids' && item.effect === 'applied'))
  .map(entry => actions[entry.id])
  .filter(Boolean)

const actionsForPrompt = (text, context = {}) => actionsFromConditions(evaluateConditions(text, context))

for (const [id, action] of Object.entries(actions)) action.id = id

const triggerMcpServers = (fired, session) => fired.flatMap((action) => action.mcpServers?.(session) || [])

const prependNotesWithProvenance = async (fired, session, prompt, { preview = false, context = sessionContext(session) } = {}) => {
  if (prompts.includeOncePerReference('kanbanReferences', session.provider, context)) {
    const included = new Set(context.appliedKanbanReferences || [])
    prompt = provenance.assemble(prompt.sections.filter(part => part.promptId !== 'kanbanReferences'
      || !included.has(part.referenceNumber)), prompt)
  }
  const notes = await Promise.all(fired.map(async action => {
    if (action.sections) return action.sections(session, context, prompt, { preview })
    const note = await (preview ? action.preview?.(session, context) : action.prepend?.(session, context))
    return note ? { ...provenance.section('system', 'Harness trigger instructions', note), promptId: action.id } : null
  }))
  return provenance.prependAfterPrefix(notes.flat().filter(Boolean), prompt)
}

const prependNotes = async (fired, session, text) =>
  (await prependNotesWithProvenance(fired, session, provenance.supplied(text))).text

module.exports = { actions, actionsFromConditions, firedActions, actionsForPrompt, triggerMcpServers, prependNotes, prependNotesWithProvenance }
