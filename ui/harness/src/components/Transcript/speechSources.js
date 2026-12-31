import { createSpeechSource, randomUUID } from 'component-library'

const eventIds = new WeakMap()

export const speechItemId = (event) => {
  if (event.speechSourceId) return event.speechSourceId
  let id = event.itemId ?? event.eventId ?? event.id
  if (id == null) {
    if (!eventIds.has(event)) eventIds.set(event, randomUUID())
    id = eventIds.get(event)
  }
  return JSON.stringify([event.runId, event.type, id])
}

export const providerSections = (prompt) => {
  return Array.isArray(prompt.sections)
    && prompt.sections.every((section) => typeof section?.text === 'string')
    && prompt.sections.map((section) => section.text).join('') === prompt.text
    ? prompt.sections
    : [{ kind: 'unknown', label: 'Captured prompt · sources unavailable', text: prompt.text }]
}

export const captureSpeechSource = (root, sourceId, text) => {
  const element = [...(root?.querySelectorAll('[data-speech-source-id]') || [])]
    .find((node) => node.dataset.speechSourceId === sourceId)
  return createSpeechSource(element, sourceId, text)
}

export const promptSpeechSources = (root, item, text, full = false) => {
  const sourceId = speechItemId(item)
  const captured = item.providerPrompt
  if (!captured) return [captureSpeechSource(root, sourceId, text)]
  const sections = providerSections(captured).map((section, index) => ({ ...section, index }))
  const rewritten = sections.filter((section) => section.kind === 'rewritten')
  const user = sections.filter((section) => ['user', 'rewritten'].includes(section.kind))
  // Only associate a selected prompt with sections whose provenance and complete
  // contents match it. A plain full capture may contain extra system/context text.
  const selected = full && rewritten.length && rewritten.map((section) => section.text).join('') === text
    ? rewritten : user.length && user.map((section) => section.text).join('') === text ? user : null
  const wholeId = `${sourceId}:provider`
  const whole = captured.text === text ? captureSpeechSource(root, wholeId, text) : null
  if (whole?.mappings?.length) return [whole]
  if (selected) {
    let offset = 0
    const mappings = selected.flatMap(section => {
      const source = captureSpeechSource(root, `${sourceId}:section:${section.index}`, section.text)
      const shifted = source.mappings.map(mapping => ({ ...mapping, start: mapping.start + offset, end: mapping.end + offset }))
      offset += section.text.length
      return shifted
    })
    // Sections supply DOM mappings, not speech pages. References can span sections.
    return [{ sourceId: `${sourceId}:${full ? 'prompt' : 'message'}`, text, mappings }]
  }
  return [{ sourceId: `${sourceId}:${full ? 'prompt' : 'message'}`, text }]
}
