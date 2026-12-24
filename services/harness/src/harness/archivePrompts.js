const { listRunsAsync } = require('../store/runStore')
const { isUserMessage } = require('../store/chatInteractionStore')
const eventLog = require('../store/eventLog')

const userText = (source, fallback) => {
  if (typeof source?.originalText === 'string') return source.originalText
  const parts = source?.sections?.filter(part => part.kind === 'user' || part.kind === 'rewritten')
  if (parts?.length) return parts.map(part => part.text).join('')
  if (source?.sections?.some(part => part.kind === 'system')) return ''
  return fallback ?? ''
}

// A steer can change the task without starting another run. Use provider
// captures for the user's words, never the injected instructions or tool log.
const deliveredSteers = async (sessionId, end = Infinity) => {
  const byRun = new Map()
  const byItem = new Map()
  let offset = 0
  while (offset < end) {
    const chunk = await eventLog.readFromAsync(sessionId, offset, undefined, { maxBytes: 128 * 1024, end })
    if (chunk.offset <= offset) break
    offset = chunk.offset
    for (const event of chunk.events) {
      if (event.type === 'user' && event.steer && !event.secret && !event.undelivered && event.messageType !== 'agent') {
        const steer = { text: event.text }
        if (!byRun.has(event.runId)) byRun.set(event.runId, [])
        byRun.get(event.runId).push(steer)
        if (event.itemId) byItem.set(event.itemId, steer)
      }
      if (event.type === 'provider_prompt' && byItem.has(event.userItemId)) {
        const steer = byItem.get(event.userItemId)
        steer.text = userText(event, steer.text)
      }
    }
  }
  return byRun
}

const clip = (text, limit) => text.length <= limit ? text :
  [text.slice(0, limit / 2), text.slice(-limit / 2)].join('\n[…omitted…]\n')

// Keep the original task, the most recent request and the final outcome
// even when a long chain of automatic continuations fills the recent window.
const boundedConversation = turns => {
  const latestRequest = turns.findLastIndex(turn => turn.user)
  const selected = turns.filter((turn, index) => index === 0 || index === latestRequest || index >= turns.length - 20)
  const limit = Math.min(10000, Math.floor(48000 / (2 * selected.length)))
  return selected.map(turn => ({
    ...(turn.user && { user: clip(turn.user, turn === turns[0] || turn === turns[latestRequest] ? 10000 : limit) }),
    ...(turn.result && { result: clip(turn.result, turn === turns.at(-1) ? 12000 : limit) }),
    status: turn.status,
  }))
}

const archivePrompts = async (sessionId, end) => {
  const runs = (await listRunsAsync(sessionId)).filter(run => !run.localCommand && !run.secret)
  const latest = runs.at(-1)
  if (latest?.status !== 'completed' || typeof latest.result !== 'string' || !latest.result.trim()) return null
  const steers = await deliveredSteers(sessionId, end)
  const turns = []
  for (const run of runs) {
    const messages = []
    if (isUserMessage(run)) {
      const request = userText(run.promptProvenance, run.prompt).trim()
      if (!request) return null
      messages.push(request)
    }
    for (const steer of steers.get(run.id) || []) {
      if (!steer.text?.trim()) return null
      messages.push(steer.text.trim())
    }
    if (!messages.length && !turns.length) continue
    const result = typeof run.result === 'string' ? run.result.trim() : ''
    turns.push({ user: messages.join('\n\n'), result, status: run.status })
  }
  return turns.length ? boundedConversation(turns) : null
}

module.exports = { archivePrompts }
