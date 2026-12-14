const config = require('../config')
const prompts = require('../prompts')
const { sessionContext } = require('../prompt/context')
const { readForkHistory, historyFile, conversationEvents } = require('./fork')

const HARNESS_TRANSFER_MAX_CHARS = process.env.HARNESS_TRANSFER_MAX_CHARS

// The whole transcript is sent when it fits. This bound keeps the first prompt
// inside a context window and under the prompt publisher's message limit.
const DEFAULT_MAX_CHARS = 600000
const MIN_FIELD_CHARS = 256
// Bookkeeping events such as request metrics and usage are not conversation.
const EVENT_TYPES = ['user', 'text', 'thinking', 'reasoning', 'tool_call', 'plan', 'error', 'result']
// Shortened in this order when the transcript is too long: tool traffic, then
// thinking, then messages.
const TIERS = [['tool_call'], ['thinking'], ['user', 'assistant', 'plan', 'question', 'error']]
const FIELDS = ['text', 'input', 'output', 'error']

const maxChars = () => {
  const value = Number(HARNESS_TRANSFER_MAX_CHARS)
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_CHARS
}

const planText = row => [
  row.explanation,
  ...(Array.isArray(row.plan)
    ? row.plan.map(step => `${step.status || 'pending'}: ${step.step || step.content || ''}`)
    : [typeof row.plan === 'string' ? row.plan : '']),
].filter(Boolean).join('\n')

const record = row => {
  if (row.type === 'user') {
    return { type: 'user', text: row.text ?? '',
      ...(row.images?.length ? { images: row.images.map(image => image.name || image.id || 'unnamed') } : {}) }
  }
  if (row.type === 'text') return { type: 'assistant', text: row.text }
  if (row.type === 'result') return { type: 'assistant', text: row.result }
  if (['thinking', 'reasoning'].includes(row.type)) return { type: 'thinking', text: row.text }
  if (row.type === 'plan') return { type: 'plan', text: planText(row) }
  if (row.type === 'question') return { type: 'question', text: row.question, options: row.options }
  if (row.type === 'error') return { type: 'error', text: row.message }
  return { type: 'tool_call', name: row.name, input: row.input, output: row.output, status: row.status,
    ...(row.exitCode == null ? {} : { exitCode: row.exitCode }),
    ...(row.error == null || row.error === row.output ? {} : { error: row.error }) }
}

// One record per message, thinking block, and tool call, oldest first. Streamed
// fragments are merged the same way as the transcript view.
const transcriptRecords = (history) => {
  const rows = conversationEvents(history.events.filter(event => EVENT_TYPES.includes(event.type)))
  const spoke = new Set(rows.filter(row => row.type === 'text' && row.text?.trim()).map(row => row.runId))
  const reported = new Set(rows.filter(row => row.type === 'result' && typeof row.result === 'string').map(row => row.runId))
  // A final result repeats the streamed reply. Keep it only for runs without one.
  const kept = rows.filter(row => row.type !== 'result' || (typeof row.result === 'string' && !spoke.has(row.runId)))
  for (const run of history.runs) {
    if (run.prompt != null || run.images?.length) {
      kept.push({ type: 'user', text: run.prompt || '', images: run.images, ts: run.startedAt || 0 })
    }
    if (typeof run.result === 'string' && !spoke.has(run.id) && !reported.has(run.id)) {
      kept.push({ type: 'result', result: run.result, ts: run.endedAt || run.startedAt || 0 })
    }
  }
  for (const question of history.questions) {
    kept.push({ type: 'question', question: question.question, options: question.options, ts: question.createdAt || 0 })
    if (question.status === 'answered') {
      kept.push({ type: 'user', text: question.secret ? '[secret answer omitted]' : String(question.answer ?? ''),
        ts: question.answeredAt || question.createdAt || 0 })
    }
  }
  kept.sort((a, b) => (a.ts || 0) - (b.ts || 0) || Number(b.type === 'user') - Number(a.type === 'user'))
  return kept.map(record).filter(item => item.type === 'tool_call' || item.images
    || (typeof item.text === 'string' && item.text.trim()))
}

// Keep the start and end of a long value; the end of tool output usually holds the outcome.
const clip = (value, cap) => {
  if (value == null) return value
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (text.length <= cap) return value
  const head = Math.ceil(cap * 0.6)
  return `${text.slice(0, head)}\n[${text.length - cap} characters omitted]\n${text.slice(text.length - (cap - head))}`
}

const fit = (records, budget) => {
  const tierOf = item => TIERS.findIndex(types => types.includes(item.type))
  const encode = caps => records.map((item) => {
    const cap = caps[tierOf(item)]
    if (cap == null) return JSON.stringify(item)
    return JSON.stringify({ ...item, ...Object.fromEntries(FIELDS.filter(key => item[key] != null).map(key => [key, clip(item[key], cap)])) })
  })
  const size = lines => lines.reduce((sum, line) => sum + line.length + 1, 0)
  let lines = encode([])
  if (size(lines) <= budget) return { lines, shortened: false, dropped: 0 }
  const caps = []
  for (let tier = 0; tier < TIERS.length; tier += 1) {
    caps[tier] = MIN_FIELD_CHARS
    // Even the floor does not fit, so the next tier is shortened as well.
    if (size(encode(caps)) > budget) continue
    let low = MIN_FIELD_CHARS
    let high = budget
    while (low < high) {
      caps[tier] = Math.ceil((low + high) / 2)
      if (size(encode(caps)) <= budget) low = caps[tier]
      else high = caps[tier] - 1
    }
    caps[tier] = low
    return { lines: encode(caps), shortened: true, dropped: 0 }
  }
  lines = encode(caps)
  let total = size(lines)
  let dropped = 0
  while (dropped < lines.length - 1 && total > budget) {
    total -= lines[dropped].length + 1
    dropped += 1
  }
  return { lines: lines.slice(dropped), shortened: true, dropped }
}

// First prompt of a chat moved to another provider or model: its transcript as
// text, with tool calls and their results.
const historyPrompt = (session, writeDir = config.writeDir, context = {}) => {
  const history = readForkHistory(session.id, writeDir)
  if (!history) throw new Error(`Moved chat transcript is missing for ${session.id}`)
  const { lines, shortened, dropped } = fit(transcriptRecords(history), maxChars())
  const notes = shortened
    ? `\nThe transcript was too long to send whole. Long entries were shortened${dropped
      ? `, and the ${dropped} oldest records were left out` : ''}. The full records are in ${JSON.stringify(historyFile(session.id, writeDir))}; read from it when you need a missing part.`
    : ''
  const source = [history.sourceProvider, history.sourceModel].filter(Boolean).join(' · ') || 'unknown'
  return [
    prompts.render('transferHistory', { source, notes }, session.provider, { ...sessionContext(session), ...context }),
    '<moved_transcript>',
    lines.join('\n'),
    '</moved_transcript>',
  ].filter(Boolean).join('\n\n')
}

module.exports = { historyPrompt, transcriptRecords }
