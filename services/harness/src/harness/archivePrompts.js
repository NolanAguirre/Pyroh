const { listRunsAsync } = require('../store/runStore')
const { isUserMessage, lastUserTime } = require('../store/chatInteractionStore')
const eventLog = require('../store/eventLog')

const userText = (source, fallback) => {
  if (typeof source?.originalText === 'string') return source.originalText
  const parts = source?.sections?.filter(part => part.kind === 'user' || part.kind === 'rewritten')
  if (parts?.length) return parts.map(part => part.text).join('')
  if (source?.sections?.some(part => part.kind === 'system')) return ''
  return fallback ?? ''
}

// Delivered steers belong to the same run. Match their provider captures to
// recover the user's original text without sending the assembled instructions.
const latestSteer = async (sessionId, since) => {
  // Most conversations end with a regular send. Older chats lack this checkpoint.
  const sent = await lastUserTime(sessionId)
  if (sent && sent <= since) return
  let offset = 0
  let latest
  while (true) {
    const chunk = await eventLog.readFromAsync(sessionId, offset, undefined, { maxBytes: 128 * 1024 })
    if (chunk.offset <= offset) return latest
    offset = chunk.offset
    for (const event of chunk.events) {
      if (event.type === 'user' && event.steer && event.messageType !== 'agent' && !event.secret &&
          (event.interactionAt || event.ts) >= since) {
        latest = { id: event.itemId, text: event.text }
      }
      if (event.type === 'provider_prompt' && latest?.id && event.userItemId === latest.id) {
        latest.text = userText(event, latest.text)
      }
    }
  }
}

const archivePrompts = async sessionId => {
  const runs = (await listRunsAsync(sessionId)).filter(isUserMessage)
  if (!runs.length) return null
  const start = runs[0]
  const end = runs.at(-1)
  const steer = await latestSteer(sessionId, end.startedAt)
  const first = userText(start.promptProvenance, start.prompt)
  const last = steer ? steer.text : userText(end.promptProvenance, end.prompt)
  return first.trim() && last?.trim() ? { first, last } : null
}

module.exports = { archivePrompts }
