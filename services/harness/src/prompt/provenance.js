const crypto = require('crypto')

const section = (kind, label, text) => ({ kind, label, text: text == null ? '' : String(text) })
const assemble = (sections, metadata = {}) => ({
  ...metadata,
  text: sections.map(part => part.text).join(''),
  sections: sections.map(part => ({ ...part })),
})

// Unknown callers may supply generated instructions or mixed content. Do not
// guess provenance by inspecting their text or claim a missing original input.
const supplied = (text, provenance) => {
  text = text == null ? '' : String(text)
  const metadata = {}
  for (const key of ['originalText', 'rewrittenText', 'triggerText', 'userItemId', 'promptAutomationId']) {
    if (typeof provenance?.[key] === 'string') metadata[key] = provenance[key]
  }
  if (['user', 'agent'].includes(provenance?.messageType)) metadata.messageType = provenance.messageType
  if (provenance?.promptAutomationsParsed === true) metadata.promptAutomationsParsed = true
  if (provenance?.speechToText === true) metadata.speechToText = true
  if (provenance?.speechRewritten === true) metadata.speechRewritten = true
  const parts = provenance?.sections
  const valid = Array.isArray(parts) && parts.every(part => part &&
    ['system', 'user', 'rewritten', 'context'].includes(part.kind) &&
    typeof part.label === 'string' && typeof part.text === 'string') &&
    parts.map(part => part.text).join('') === text
  return assemble(valid ? parts : [section('context', 'Supplied prompt (source unavailable)', text)], metadata)
}

const userPrompt = (text, originalText) => assemble([
  section(typeof originalText === 'string' && text !== originalText ? 'rewritten' : 'user',
    typeof originalText === 'string' && text !== originalText ? 'Rewritten user text' : 'User text', text),
], { messageType: 'user', ...(typeof originalText === 'string' ? {
  originalText,
  ...(text !== originalText ? { rewrittenText: text } : {}),
} : {}) })

const agentPrompt = (text, label = 'Agent message') => assemble([
  section('context', label, text),
], { messageType: 'agent' })

const prepend = (parts, prompt, index = 0) => assemble([
  ...prompt.sections.slice(0, index),
  ...parts.map(part => ({ ...part, text: `${part.text}\n\n` })),
  ...prompt.sections.slice(index),
], prompt)

// Keep the shared first-message sections together for prefix caching.
const prependAfterPrefix = (parts, prompt) => prepend(parts, prompt, prompt.fixedPrefixLength)

const slice = (prompt, start, end) => {
  let offset = 0
  return prompt.sections.flatMap(part => {
    const from = Math.max(0, start - offset)
    const to = Math.min(part.text.length, end - offset)
    offset += part.text.length
    return to > from ? [{ ...part, text: part.text.slice(from, to) }] : []
  })
}

const capture = (prompt, fields = {}) => {
  const snapshot = supplied(prompt.text, prompt)
  delete snapshot.promptAutomationId
  delete snapshot.promptAutomationsParsed
  delete snapshot.triggerText
  // Options can be mutated by an SDK after send. Persist a detached JSON value,
  // matching the event log format, without retaining callbacks or live objects.
  const event = { ...JSON.parse(JSON.stringify(fields)), ...snapshot, type: 'provider_prompt', captureId: crypto.randomUUID(), capturedAt: Date.now() }
  event.sections = Object.freeze(event.sections.map(part => Object.freeze(part)))
  const freeze = value => {
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) freeze(child)
      Object.freeze(value)
    }
    return value
  }
  return freeze(event)
}

module.exports = { section, assemble, supplied, userPrompt, agentPrompt, prepend, prependAfterPrefix, slice, capture }
