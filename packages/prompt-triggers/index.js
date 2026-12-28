import { diagrams } from './triggers/diagrams.js'
import { addMemory } from './triggers/addMemory.js'
import { devIds } from './triggers/devIds.js'
import { devIdPaths } from './triggers/devIdPaths.js'
import { sessionIdPaths } from './triggers/sessionIdPaths.js'
import { chatIdPaths } from './triggers/chatIdPaths.js'
import { runIdPaths } from './triggers/runIdPaths.js'
import { makefileRules } from './triggers/makefileRules.js'
import { makefileConventions } from './triggers/makefileConventions.js'
import { toolkitTerminology } from './triggers/toolkitTerminology.js'
import { bootstrapServices } from './triggers/bootstrapServices.js'
import { javascriptConventions } from './triggers/javascriptConventions.js'
import { newWorkspace } from './triggers/newWorkspace.js'
import { kanbanReferences } from './triggers/kanbanReferences.js'
import { kanbanIds } from './triggers/kanbanIds.js'

// Keep command matching and help text together as the command list grows.
export const INPUT_COMMANDS = [
  {
    type: 'help',
    usage: 'help',
    label: 'Show help',
    description: 'List all harness input commands in this session’s transcript. No agent is started. You can also use /help.',
    pattern: /^(?:help|\/help)$/i,
  },
  {
    type: 'analyze-subagent',
    usage: 'analyze subagent',
    label: 'Analyze subagents',
    description: 'Compare measured coordinator and descendant token usage with a rebuilt single-agent transcript. Insert child work at its spawn, remove delegation overhead, and count the retained messages and tool results at every remaining request. Count generated output once and include it in later context when retained. Do not add original request totals as new content or invent requests from token averages. Missing request boundaries, provider context and tokenizer support remain explicit uncertainties. The report includes request counts and a JSON audit. Cached input is included in measured tokens; this is not a money comparison. Legacy shared, requests and output options are recorded but do not change the replay.',
    pattern: /^analyze\s+subagent(?:\s+(.*))?$/i,
    arguments: (match) => ({ assumptions: (match[1] || '').trim() }),
  },
  {
    type: 'create-checkpoint',
    usage: 'create checkpoint <name>',
    label: 'Create checkpoint',
    description: 'Save an analytics checkpoint at the current time. Use its name in the analytics date filter. A name is required and can contain spaces, up to 200 characters.',
    pattern: /^create\s+checkpoint(?:\s+(.*))?$/i,
    arguments: (match) => ({ name: (match[1] || '').trim() }),
  },
]

export const inputCommandHelp = () => [
  '# THIS IS NOT AN AGENT, THIS IS A HARNESS HELP MODE',
  '',
  'Enter a command by itself on one line in the message box. Commands are case-insensitive and run in the harness without contacting an agent.',
  '',
  ...INPUT_COMMANDS.flatMap((command) => [
    `### ${command.usage}`,
    command.description,
    '',
  ]),
].join('\n').trimEnd()

// Commands occupy the entire input; mentions inside prose or multiline prompts
// remain ordinary agent input. Keep a bare command recognizable for validation.
export const parseInputCommand = (text) => {
  if (typeof text !== 'string' || /[\r\n\u2028\u2029]/.test(text)) return null
  for (const command of INPUT_COMMANDS) {
    const match = command.pattern.exec(text.trim())
    if (match) return { type: command.type, ...command.arguments?.(match) }
  }
  return null
}

// Pure and synchronous matching for backend consumers. Draft highlights and
// activation feedback come from the backend evaluator. Patterns need `g`.
//
// scope: 'message' applies to every user message (prompts, follow-ups,
// queued messages, steers, answers); 'first' only to the first prompt sent
// to a new agent or subagent.
export const TRIGGERS = [devIds, diagrams, addMemory, devIdPaths, sessionIdPaths, runIdPaths, chatIdPaths, kanbanIds, kanbanReferences, makefileRules, makefileConventions, toolkitTerminology, bootstrapServices, newWorkspace]

export const inScope = (trigger, { first = true } = {}) => first || trigger.scope !== 'first'

// Negative triggers suppress the prompt with the same id. Any text pattern or
// optional when(text, context) condition can exclude it, even without a positive
// trigger. Check incoming text before adding harness instructions or paths.
export const NEGATIVE_TRIGGERS = [javascriptConventions]

export const hasNegativeTrigger = (text, id, options = {}) => NEGATIVE_TRIGGERS.some(trigger =>
  trigger.id === id && inScope(trigger, options) && (
    (typeof text === 'string' && (trigger.patterns ?? []).some(pattern =>
      new RegExp(pattern.source, pattern.flags).test(text))) ||
    trigger.when?.(text, options) === true
  ))

// Matches from every applicable trigger, sorted by position. When matches
// overlap, the earlier (then longer) one wins. `first: false` skips
// first-prompt-only triggers.
export const findTriggers = (text, options = {}) => {
  if (typeof text !== 'string' || !text) return []
  const matches = []
  for (const trigger of TRIGGERS) {
    if (!inScope(trigger, options) || hasNegativeTrigger(text, trigger.id, options)) continue
    for (const pattern of trigger.patterns) {
      for (const match of text.matchAll(pattern)) {
        if (!match[0] || trigger.accepts?.(match) === false) continue
        matches.push({ id: trigger.id, start: match.index, end: match.index + match[0].length, text: match[0] })
      }
    }
  }
  matches.sort((a, b) => a.start - b.start || b.end - a.end)
  const out = []
  for (const match of matches) {
    if (out.length && match.start < out[out.length - 1].end) continue
    out.push(match)
  }
  return out
}

export const hasTrigger = (text, id, options) => findTriggers(text, options).some((match) => match.id === id)

export { matchMcpKeywords } from './mcp.js'
export { runReference, decodeRunReference, runReferencePattern } from './triggers/runIdPaths.js'
export { findKanbanReferences, kanbanReferenceNumber } from './triggers/kanbanReferences.js'
export { kanbanId, decodeKanbanId, findKanbanIds, epicHeader } from './triggers/kanbanIds.js'
