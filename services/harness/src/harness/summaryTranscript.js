const fs = require('fs/promises')
const config = require('../config')
const eventLog = require('../store/eventLog')
const questionStore = require('../store/questionStore')
const paths = require('../store/paths')
const { readJsonAsync } = require('../store/jsonFile')
const { readRecordPromptAsync } = require('../store/recordPrompt')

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
    if (header.length + 4 > TEXT_CHARS) throw new Error('Transcript record header exceeds the prompt limit')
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

const printable = value => typeof value === 'string' ? value : JSON.stringify(value)

const mergeTool = (record, event) => {
  for (const key of ['name', 'input', 'status', 'output', 'error', 'exitCode']) {
    if (event[key] != null) record[key] = event[key]
  }
  if (event.outputDelta != null && event.output == null) record.output = (record.output || '') + event.outputDelta
}

const toolText = record => {
  const { name, input, status, exitCode, output, error } = record
  // Question tools can echo a secret response. Use the question store instead.
  if (/ask_?user|request_?user_?input/i.test(name)) return ''
  return [
    [name, status, exitCode == null ? null : `exit=${exitCode}`].filter(Boolean).join(' '),
    printable(input), printable(output), error !== output && printable(error),
  ].filter(Boolean).join('\n')
}

// Merge across read boundaries so replacements and final results don't repeat
// streamed text. Only compaction collects tool outcomes and prompt anchors.
const readRecords = async (source, cursor, end, writeDir, range) => {
  const records = []
  const byId = new Map()
  let adjacent = null
  while (cursor.offset < end) {
    const start = cursor.offset
    range?.signal?.throwIfAborted()
    const chunk = await eventLog.readFromAsync(source.id, start, writeDir, { maxBytes: READ_BYTES, end })
    if (chunk.offset <= start) throw new Error(`Source transcript has an incomplete boundary: ${source.id}`)
    for (const [index, event] of chunk.events.entries()) {
      if (range) {
        range.observe(event)
        if (event.type === 'thinking' || event.type === 'reasoning' ||
          (event.type === 'user' && (event.secret || (range.excludeRunId && event.runId === range.excludeRunId)))) {
          adjacent = null
          continue
        }
      }
      const tool = range && event.type === 'tool_call'
      const text = eventText(event)
      if (!tool && !text && !event.replace) {
        adjacent = null
        continue
      }
      if (!tool && !['text', 'thinking', 'reasoning', 'user', 'plan', 'question', 'error', 'result'].includes(event.type)) continue
      const from = index ? chunk.offsets[index - 1] : start
      const through = chunk.offsets[index]
      const itemId = event.itemId || (tool ? event.toolUseId : event.itemId)
      const key = itemId ? `${event.runId}:${event.type}:${itemId}` : null
      const prior = key ? byId.get(key) : ['text', 'thinking', 'reasoning'].includes(event.type) &&
        adjacent?.type === event.type && adjacent.runId === event.runId ? adjacent : null
      const record = prior || { type: event.type, runId: event.runId, itemId,
        questionId: event.type === 'question' ? event.id : undefined,
        messageType: event.messageType, steer: event.steer, ts: event.ts, from }
      if (tool) mergeTool(record, event)
      else record.text = prior && !event.replace && (event.delta || !key)
        ? (prior.text || '') + text : text
      record.ref = `events.jsonl#bytes=${record.from}-${through}`
      if (!prior) records.push(record)
      if (key) byId.set(key, record)
      adjacent = key ? null : record
    }
    cursor.offset = chunk.offset
  }
  for (const record of records) {
    if (record.type === 'tool_call') record.text = toolText(record)
  }
  return records
}

// Scan the complete immutable idle boundary before sending anything. Tool-only
// spans cost local reads, never model requests.
const snapshot = async (source, previous, runs, end) => {
  if (!previous || !Number.isFinite(previous.offset) || previous.offset < 0 ||
    !previous.runs || !previous.answers) {
    throw new Error(`Source transcript receipts are missing: ${source.id}. Restore the saved cursor before continuing; history replay is blocked.`)
  }
  if (end < previous.offset) throw new Error(`Source transcript was truncated: ${source.id}`)
  const cursor = { offset: previous.offset, runs: { ...previous.runs }, answers: { ...previous.answers } }
  const records = await readRecords(source, cursor, end, config.writeDir)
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
  return { cursor, parts: transcriptParts(records), end, index: 0 }
}

const transcriptParts = records => {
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
  return promptParts(compact)
}

// Ordinary opening messages live in run files. Anchor them to the provider
// send in this interval, never to a later steer, telemetry event or result.
const compactionParts = async ({ session, writeDir, signal, start, end, excludeRunId, previousSummary }) => {
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end < start) {
    throw new Error('Invalid compaction byte range')
  }
  const openings = new Map()
  const runs = new Set()
  const questions = new Set()
  let firstTs
  let lastTs
  const observe = event => {
    if (Number.isFinite(event.ts)) {
      firstTs ??= event.ts
      lastTs = event.ts
    }
    if (event.type === 'question') questions.add(event.id)
    const id = event.runId
    if (!id || id === excludeRunId) return
    if (event.type === 'provider_prompt' && (!event.userItemId || event.userItemId === `user:${id}`)) {
      openings.set(id, event)
    } else if (!runs.has(id) && !['model_request', 'model_request_evidence'].includes(event.type)) {
      openings.set(id, { ts: event.ts, unanchored: true })
    }
    runs.add(id)
  }
  const records = await readRecords(session, { offset: start }, end, writeDir, { signal, observe, excludeRunId })
  for (const [id, opening] of openings) {
    signal?.throwIfAborted()
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) continue
    const file = paths.runFile(session.id, id, writeDir)
    const run = await readJsonAsync(file)
    if (start && opening.unanchored && !(run?.startedAt >= firstTs)) continue
    const prompt = run?.promptProvenance?.originalText ?? opening.originalText ??
      (run && await readRecordPromptAsync(run, file)) ??
      opening.sections?.filter(part => ['user', 'rewritten'].includes(part.kind)).map(part => part.text).join('')
    const text = (prompt || '') + imageText(run?.images || opening.images)
    if (text.trim()) records.push({ type: 'source_prompt', runId: id, ts: run?.startedAt ?? opening.ts,
      text, messageType: run?.promptProvenance?.messageType || opening.messageType || 'user', ref: `runs/${id}.prompt.txt` })
  }
  let atEnd
  const secrets = new Set()
  for (const question of await questionStore.listQuestionsAsync(session.id, writeDir)) {
    signal?.throwIfAborted()
    if (question.status !== 'answered') continue
    if (question.secret) {
      for (const value of [question.answer].flat()) {
        if (typeof value === 'string' && value) {
          secrets.add(value)
          secrets.add(JSON.stringify(value).slice(1, -1))
        }
      }
    }
    if (excludeRunId && question.runId === excludeRunId) continue
    if (!questions.has(question.id) && (!runs.has(question.runId) || question.answeredAt < firstTs)) continue
    // Answers are committed separately, just before the daemon logs its
    // return to running. At the live tail that status may still be missing.
    if (question.answeredAt > lastTs) {
      atEnd ??= (await fs.stat(paths.eventsFile(session.id, writeDir))).size === end
      if (!atEnd) continue
    }
    records.push({ type: 'answer', runId: question.runId, questionId: question.id,
      ts: question.answeredAt, text: `${question.question}\n${question.secret ? '[secret answer omitted]' : printable(question.answer)}`,
      ref: `questions/${question.id}.json` })
  }
  // A provider can echo an answer in a later tool snapshot or message.
  if (previousSummary) records.unshift({ type: 'previous_summary', text: previousSummary, ref: 'prior compaction' })
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    for (const record of records) record.text = record.text.replaceAll(secret, '[secret answer omitted]')
  }
  return transcriptParts(records)
}

const handoffParts = text => promptParts([{ type: 'previous_summary', text, ref: 'rolling handoff' }])

module.exports = { snapshot, compactionParts, handoffParts }
