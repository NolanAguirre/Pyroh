const config = require('../config')
const eventLog = require('../store/eventLog')
const questionStore = require('../store/questionStore')

const READ_BYTES = 128 * 1024
const TEXT_CHARS = 48 * 1024

const imageText = images => images?.length
  ? `\n[Images: ${images.map(image => image.name || image.id || 'unnamed').join(', ')}]`
  : ''

const eventText = event => {
  if (['text', 'thinking', 'reasoning', 'user'].includes(event.type)) return (event.text || '') + imageText(event.images)
  if (event.type === 'plan') return [event.explanation,
    ...(Array.isArray(event.plan) ? event.plan.map(step => `${step.status || 'pending'}: ${step.step || step.content || ''}`) : [event.plan]),
  ].filter(Boolean).join('\n')
  if (event.type === 'question') return [event.question, event.options?.join('\n')].filter(Boolean).join('\n')
  if (event.type === 'error') return event.message || ''
  if (event.type === 'result' && typeof event.result === 'string') return event.result
  return ''
}

// Bound model input by retained text, not raw JSONL size. Repeat references when
// a large record spans prompts, without splitting a UTF-16 surrogate pair.
const promptParts = records => {
  const parts = []
  let part = ''
  for (const record of records) {
    if (!record.text?.trim()) continue
    const header = `[${record.type}${record.runId ? ` run=${record.runId}` : ''}${record.itemId ? ` item=${record.itemId}` : ''}${record.questionId ? ` question=${record.questionId}` : ''}${record.messageType ? ` message=${record.messageType}` : ''} ${record.ref}]\n`
    let remaining = record.text.trim()
    while (remaining) {
      if (part && part.length + header.length + Math.min(remaining.length, TEXT_CHARS - header.length - 2) + 2 > TEXT_CHARS) {
        parts.push(part)
        part = ''
      }
      let length = Math.min(remaining.length, TEXT_CHARS - part.length - header.length - 2)
      if (length < remaining.length && /[\uD800-\uDBFF]/.test(remaining[length - 1])) length -= 1
      part += `${header}${remaining.slice(0, length)}\n\n`
      remaining = remaining.slice(length)
      if (remaining) {
        parts.push(part)
        part = ''
      }
    }
  }
  if (part) parts.push(part)
  return parts
}

// A run can contain several provider segments. Match complete adjacent text
// records, so each segment's result need not repeat its streamed body.
const containsResult = (texts, result) => texts.includes(result) || ['', '\n', '\n\n'].some(separator =>
  texts.some((text, index) => {
    let joined = text
    let next = index + 1
    while (joined.length < result.length && result.startsWith(joined) && next < texts.length) {
      joined += separator + texts[next]
      next += 1
    }
    return joined === result
  }))

// Scan the complete immutable idle boundary before sending anything. Tool-only
// spans cost local reads, never model requests. Merging across read boundaries
// keeps streamed replacements and final results from duplicating source text.
const snapshot = async (source, previous, runs, end) => {
  if (!previous || !Number.isFinite(previous.offset) || previous.offset < 0 ||
    !previous.runs || !previous.answers) {
    throw new Error(`Source transcript receipts are missing: ${source.id}. Restore the saved cursor before continuing; history replay is blocked.`)
  }
  if (end < previous.offset) throw new Error(`Source transcript was truncated: ${source.id}`)
  const cursor = { offset: previous.offset, runs: { ...previous.runs }, answers: { ...previous.answers } }
  const records = []
  const byId = new Map()
  let adjacent = null
  while (cursor.offset < end) {
    const start = cursor.offset
    const chunk = await eventLog.readFromAsync(source.id, start, config.writeDir, { maxBytes: READ_BYTES, end })
    if (chunk.offset <= start) throw new Error(`Source transcript has an incomplete boundary: ${source.id}`)
    for (const [index, event] of chunk.events.entries()) {
      const text = eventText(event)
      if (!text && !event.replace) {
        adjacent = null
        continue
      }
      if (!['text', 'thinking', 'reasoning', 'user', 'plan', 'question', 'error', 'result'].includes(event.type)) continue
      const from = index ? chunk.offsets[index - 1] : start
      const through = chunk.offsets[index]
      const key = event.itemId ? `${event.runId}:${event.type}:${event.itemId}` : null
      const prior = key ? byId.get(key) : ['text', 'thinking', 'reasoning'].includes(event.type) &&
        adjacent?.type === event.type && adjacent.runId === event.runId ? adjacent : null
      const record = prior || { type: event.type, runId: event.runId, itemId: event.itemId,
        questionId: event.type === 'question' ? event.id : undefined,
        messageType: event.messageType, steer: event.steer, ts: event.ts, from }
      record.text = prior && !event.replace && (event.delta || !key)
        ? (prior.text || '') + text : text
      record.ref = `events.jsonl#bytes=${record.from}-${through}`
      if (!prior) records.push(record)
      if (key) byId.set(key, record)
      adjacent = key ? null : record
    }
    cursor.offset = chunk.offset
  }
  for (const run of runs) {
    const receipt = { ...cursor.runs[run.id] }
    if (!receipt.prompt) {
      const text = (run.promptProvenance?.originalText ?? run.prompt ?? '') + imageText(run.images)
      if (text.trim()) records.push({ type: 'source_prompt', runId: run.id, ts: run.startedAt,
        text, messageType: run.promptProvenance?.messageType || 'user', ref: `runs/${run.id}.prompt.txt` })
      receipt.prompt = true
    }
    if (run.endedAt && !receipt.result) {
      if (typeof run.result === 'string' && run.result.trim()) records.push({ type: 'result', runId: run.id,
        ts: run.endedAt, text: run.result, ref: `runs/${run.id}.json` })
      records.push({ type: 'run_outcome', runId: run.id, ts: run.endedAt,
        text: [run.status, run.error].filter(Boolean).join('\n'), ref: `runs/${run.id}.json` })
      receipt.result = true
    }
    cursor.runs[run.id] = receipt
  }
  for (const question of await questionStore.listQuestionsAsync(source.id, config.writeDir)) {
    if (question.status !== 'answered' || cursor.answers[question.id]) continue
    records.push({ type: 'answer', runId: question.runId, questionId: question.id,
      ts: question.answeredAt, text: `${question.question}\n${question.secret ? '[secret answer omitted]' : question.answer}`,
      ref: `questions/${question.id}.json` })
    cursor.answers[question.id] = true
  }
  records.sort((a, b) => (a.ts || 0) - (b.ts || 0))
  const textByRun = new Map()
  const prompts = new Set()
  for (const record of records) {
    if (!record.runId) continue
    // Steers are separate user messages even when they repeat the run prompt.
    if (record.type === 'user' && !record.steer) {
      prompts.add(JSON.stringify([record.runId, record.messageType || 'user', record.text.trim()]))
    }
    if (record.type !== 'text' || !record.text.trim()) continue
    const texts = textByRun.get(record.runId) || []
    texts.push(record.text.trim())
    textByRun.set(record.runId, texts)
  }
  const results = new Set()
  const compact = records.filter(record => {
    if (!record.runId) return true
    if (record.type === 'source_prompt') {
      return !prompts.has(JSON.stringify([record.runId, record.messageType, record.text.trim()]))
    }
    if (record.type !== 'result') return true
    const text = record.text.trim()
    const texts = textByRun.get(record.runId) || []
    const key = `${record.runId}:${text}`
    if (results.has(key) || containsResult(texts, text)) return false
    results.add(key)
    return true
  })
  return { cursor, parts: promptParts(compact), end, index: 0 }
}

module.exports = { snapshot }
