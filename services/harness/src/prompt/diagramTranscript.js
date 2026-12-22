const fs = require('node:fs')
const paths = require('../store/paths')
const store = require('../store/sessionStore')
const questions = require('../store/questionStore')
const eventLog = require('../store/eventLog')
const { readForkHistory, conversationEvents } = require('../harness/fork')
const { TRIGGERS } = require('./triggers')

const [pattern] = TRIGGERS.find(trigger => trigger.id === 'diagrams').patterns
const mentionsDiagram = text => typeof text === 'string' && text.search(pattern) !== -1

// A stored prompt can already include instructions, tool descriptions and snapshots.
// Prefer its original input and the sections that actually belong to the message.
const messageText = (prompt, fallback = '') => {
  if (!prompt) return fallback
  const parts = prompt.sections || []
  const text = prompt.text ?? fallback
  const supplied = parts.length ? parts.filter(part => !part.promptId && !part.epicTicket &&
    (['user', 'rewritten'].includes(part.kind) || (part.kind === 'context' && [
      'Supplied prompt (source unavailable)', 'Task from parent agent', 'Independent agent task',
      'Agent message', 'MCP continuation',
    ].includes(part.label)))).map(part => part.text).join('') : text
  return [...new Set([prompt.triggerText !== text && prompt.triggerText, prompt.originalText, supplied]
    .filter(value => typeof value === 'string'))].join('\n')
}

const runMatches = run => mentionsDiagram(run.result) || mentionsDiagram(messageText(run.promptProvenance, run.prompt))
const questionMatches = item => mentionsDiagram(item.question) ||
  (!item.secret && item.status === 'answered' && mentionsDiagram(item.answer))

// Checkpoint only a match and a byte cursor. Fork events are copied into the local
// log. Never search serialized events, provider settings, tool calls or tool output.
const diagramHistory = async (session, writeDir, checkpoint = session.diagramTranscript) => {
  if (checkpoint?.matched) return checkpoint
  const matched = { matched: true }
  const history = !checkpoint && session.fork ? readForkHistory(session.id, writeDir) : null
  if (history?.runs?.some(runMatches) || history?.questions?.some(questionMatches)) return matched
  const runs = await store.listRunsAsync(session.id, writeDir)
  if (runs.some(runMatches) || (await questions.listQuestionsAsync(session.id, writeDir)).some(questionMatches)) return matched

  let offset = checkpoint?.offset || 0
  const messages = []
  const captured = new Set()
  while (true) {
    const page = await eventLog.readFromAsync(session.id, offset, writeDir, { maxBytes: 1024 * 1024 })
    if (page.offset === offset) break
    offset = page.offset
    for (const event of page.events) {
      if (event.type === 'provider_prompt') {
        if (event.userItemId) captured.add(event.userItemId)
        if (event.sections?.length && mentionsDiagram(messageText(event))) return matched
      } else if (event.type === 'result' && mentionsDiagram(event.result)) return matched
      else if (event.type === 'text' || event.type === 'user') messages.push(event)
    }
  }
  const found = conversationEvents(messages).some(event => {
    if (event.type === 'text') return mentionsDiagram(event.text)
    if (event.diagramMention !== undefined) return event.diagramMention
    return !captured.has(event.itemId) && mentionsDiagram(messageText(event.promptProvenance, event.text))
  })
  return { matched: found, offset }
}

// Draft evaluation runs on each keystroke. Share that work while the conversation
// is unchanged, without persisting draft matches or changing session selections.
const previews = new Map()
const previewHistory = async (session, writeDir) => {
  if (session.diagramTranscript?.matched) return true
  const file = paths.eventsFile(session.id, writeDir)
  const stat = await fs.promises.stat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  const version = [session.updatedAt, stat?.mtimeMs, stat?.size].join('/')
  const cached = previews.get(file)
  if (cached?.version === version) return cached.result
  const result = diagramHistory(session, writeDir).then(history => history.matched)
  previews.set(file, { version, result })
  if (previews.size > 32) previews.delete(previews.keys().next().value)
  try { return await result }
  catch (error) {
    if (previews.get(file)?.result === result) previews.delete(file)
    throw error
  }
}

module.exports = { diagramHistory, previewHistory, messageText, mentionsDiagram }
