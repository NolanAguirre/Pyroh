const config = require('../config')
const prompts = require('../prompts')
const { TEMPLATES } = require('../prompts/templates')
const { TRIGGERS, NEGATIVE_TRIGGERS, inScope, hasNegativeTrigger, findKanbanReferences } = require('./triggers')
const overlays = require('../prompts/overlays')

const matchesFor = (text, patterns = [], accepts) => patterns.flatMap(pattern => {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
  return [...text.matchAll(new RegExp(pattern.source, flags))]
    .filter(match => match[0] && accepts?.(match) !== false)
    .map(match => ({ start: match.index, end: match.index + match[0].length }))
})

// Detectors read incoming text independently of prompt enablement, conditions,
// message targeting and include-once state. Plugin patterns still apply.
const detectTriggers = (text, context = {}) => {
  const overlay = overlays.resolve(context)
  const incoming = typeof context.triggerText === 'string' ? context.triggerText : text
  if (typeof incoming !== 'string') return new Set()
  return new Set(TRIGGERS.filter(builtin => {
    const trigger = { ...builtin, ...overlay.triggers.get(builtin.id) }
    if (!inScope(trigger, context)) return false
    const diagrams = trigger.id === 'diagrams'
    const historyMatch = diagrams && context.diagramHistory && !overlay.triggers.get(trigger.id)?.patterns
    const input = trigger.id === 'addMemory' ? context.memoryInput ?? ''
      : diagrams ? context.diagramInput ?? incoming : incoming
    if (!historyMatch && !matchesFor(input, trigger.patterns, trigger.accepts).length) return false
    return trigger.excludePatterns === undefined
      ? !hasNegativeTrigger(incoming, trigger.id, context)
      : !matchesFor(incoming, trigger.excludePatterns).length
  }).map(trigger => trigger.id))
}

const triggerConditionExclusion = (id, text, context = {}, detected = detectTriggers(text, context)) => {
  const { onlyWhen, excludeWhen } = prompts.triggerConditions(id, context.provider, context)
  const labels = ids => ids.map(id => TRIGGERS.find(trigger => trigger.id === id)?.label || id).join(', ')
  const excluded = excludeWhen.filter(id => detected.has(id))
  if (excluded.length) return `Excluded by trigger conditions: ${labels(excluded)} detected`
  if (onlyWhen.length && !onlyWhen.some(id => detected.has(id))) {
    return `Excluded by trigger conditions: requires any of ${labels(onlyWhen)}`
  }
  return null
}

const condition = ({ id, label, description, target, defaultOn, eligible, patterns, accepts }) => ({
  id,
  evaluate: (text, context, detected) => {
    if (context.tokenOnly && target !== 'rewrite') return null
    const matchContext = prompts.includeOnce(id, context.provider, context) ? { ...context, first: true } : context
    if (!eligible(matchContext)) return null
    const overlay = overlays.resolve(context)
    const trigger = overlay.triggers.get(id)
    if (trigger?.scope && !inScope(trigger, matchContext)) return null
    const selectedPatterns = trigger?.patterns ?? patterns
    const matches = matchesFor(text, selectedPatterns, accepts)
    // A prior message or the original input can match without a span in the current draft.
    if (['diagrams', 'addMemory'].includes(id) ? !detected.has(id) : selectedPatterns && !matches.length) return null
    if (!overlay.enabled(id)) return {
      id, label, target, defaultOn, effect: 'excluded', disabledByPlugin: true, description: 'Excluded by a prompt overlay', matches,
    }
    // Keep linked MCP services available even when the bootstrap template is empty.
    if (id === 'bootstrapServices'
      ? !prompts.appliesTo(id, context.provider, context)
      : !prompts.text(id, context.provider, context)) return null
    const conditionExclusion = triggerConditionExclusion(id, text, context, detected)
    if (conditionExclusion) return {
      id, label, target, defaultOn, effect: 'excluded', description: conditionExclusion, matches,
    }
    const exclusions = NEGATIVE_TRIGGERS.filter(trigger => trigger.id === id && inScope(trigger, matchContext))
    const excluded = trigger?.excludePatterns === undefined ? hasNegativeTrigger(text, id, matchContext)
      : matchesFor(text, trigger.excludePatterns).length > 0
    if (excluded) {
      return {
        id, label, target, defaultOn, effect: 'excluded',
        description: trigger?.excludePatterns ? 'Excluded by a plugin trigger' : exclusions.map(trigger => trigger.description).join(' '),
        matches: trigger?.excludePatterns ? matchesFor(text, trigger.excludePatterns) : exclusions.flatMap(trigger => matchesFor(text, trigger.patterns)),
      }
    }
    if (target !== 'rewrite' && prompts.includeOnce(id, context.provider, context)
      && context.appliedPromptIds?.includes(id)) return {
      id, label, target, defaultOn, effect: 'excluded', description: 'Already included in this conversation', matches,
    }
    if (id === 'kanbanReferences' && prompts.includeOncePerReference(id, context.provider, context)) {
      const references = findKanbanReferences(context.triggerText ?? text)
      if (references.length && references.every(match => context.appliedKanbanReferences?.includes(match.referenceNumber))) return {
        id, label, target, defaultOn, effect: 'excluded', description: 'These references are already included in this conversation', matches,
      }
    }
    return { id, label, description, target, defaultOn, effect: 'applied', matches }
  },
})

// One backend condition list is used for draft feedback and actual sends.
// A condition returns null when neither prompt text nor MCP selection applies.
const buildConditions = (entries = TEMPLATES, triggers = TRIGGERS) => [
  ...entries.filter(entry => entry.firstMessage).map(entry => condition({
    id: entry.id, label: entry.name, description: entry.description, target: 'first', defaultOn: true,
    eligible: context => (context.first === true || prompts.includeOnce(entry.id, context.provider, context))
      && (entry.id !== 'terse' || context.terse),
  })),
  ...triggers.filter(trigger => !entries.some(entry => entry.id === trigger.id && entry.firstMessage)).map(trigger => {
    const target = ['devIdPaths', 'sessionIdPaths', 'runIdPaths', 'chatIdPaths'].includes(trigger.id) ? 'rewrite' : 'action'
    return condition({
      ...trigger, target, defaultOn: false,
      eligible: context => inScope(trigger, context)
        // Expand delegated assignments, but never scan returning workers' reports for cards.
        && !(context.messageType === 'agent' && context.first === false && ['kanbanIds', 'kanbanReferences'].includes(trigger.id))
        && (target !== 'action' || !context.textOnly)
        && (trigger.id !== 'diagrams' || require('../harness/visionAccess').availableFor(context))
        && (trigger.id !== 'addMemory' || (context.messageType === 'user' && require('../harness/directMemory').availableFor(context)))
        && (trigger.id !== 'newWorkspace' || require('../harness/workspaceAccess').availableFor(context))
        && (trigger.id !== 'devIds' || Boolean(config.harnessMcpUrl && config.devIdMcpUrl && context.workspaceId)),
    })
  }),
]
const conditions = buildConditions()

const evaluateConditions = (text, context = {}) => {
  if (typeof text !== 'string' || (!text && !context.diagramHistory && !context.diagramInput)) return []
  const overlay = overlays.resolve(context)
  const entries = [...overlay.entries.values()]
  const triggers = TRIGGERS.map(trigger => ({ ...trigger, ...overlay.triggers.get(trigger.id) }))
  const extra = [...overlay.triggers].filter(([id]) => !TRIGGERS.some(trigger => trigger.id === id)
    && !overlay.entries.get(id).firstMessage).map(([id, trigger]) => condition({
    id, label: overlay.entries.get(id).name, description: 'Plugin prompt trigger', target: 'prepend', defaultOn: false,
    patterns: trigger.patterns, eligible: context => inScope(trigger, context),
  }))
  const detected = detectTriggers(text, context)
  const evaluated = [...buildConditions(entries, triggers), ...extra].map(condition => condition.evaluate(text, context, detected)).filter(Boolean)
  return context.skipMcp ? evaluated : [...evaluated, ...require('../registry/mcp').conditionsForPrompt(text, context, evaluated, overlay)]
}

const highlightsFor = triggered => {
  const matches = triggered.flatMap(({ id, effect, matches }) => matches.map(match => ({ ...match, id, effect })))
    .sort((a, b) => a.start - b.start || b.end - a.end)
  const highlights = []
  for (const match of matches) {
    if (highlights.length && match.start < highlights.at(-1).end) continue
    highlights.push(match)
  }
  return highlights
}

module.exports = { conditions, evaluateConditions, highlightsFor, detectTriggers, triggerConditionExclusion }
