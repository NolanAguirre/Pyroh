const { execFile } = require('child_process')
const fs = require('node:fs')
const path = require('path')
const { TRIGGERS, NEGATIVE_TRIGGERS, decodeRunReference } = require('./triggers')
const { evaluateConditions, highlightsFor } = require('./conditions')
const prompts = require('../prompts')
const paths = require('../store/paths')
const { chatTranscript } = require('./chatTranscript')
const { visionTranscripts } = require('./visionTranscripts')
const provenance = require('./provenance')
const overlays = require('../prompts/overlays')
const { errorMessage } = require('../store/formatError')

// A first-message template can still depend on the incoming message.
const isFixedInstruction = ({ id, target }, context) => {
  if (target !== 'first' || !context.first || id === 'terse') return false
  const trigger = overlays.resolve(context).triggers.get(id)
  if (trigger?.patterns?.length || trigger?.excludePatterns?.length) return false
  if (trigger?.excludePatterns === undefined && NEGATIVE_TRIGGERS.some(entry => entry.id === id)) return false
  const { onlyWhen, excludeWhen } = prompts.triggerConditions(id, context.provider, context)
  const types = prompts.messageTypes(id, context.provider, context)
  return !onlyWhen.length && !excludeWhen.length && types.includes('user') && types.includes('agent')
}

const prependFirstMessage = (prompt, context, triggered) => {
  const fixed = []
  const conditional = []
  for (const entry of triggered) {
    if (entry.effect !== 'applied' || !['prepend', 'first'].includes(entry.target)) continue
    const text = prompts.text(entry.id, context.provider, context)
    if (!text) continue
    const parts = isFixedInstruction(entry, context) ? fixed : conditional
    parts.push({ ...provenance.section('system', entry.label, text), promptId: entry.id })
  }
  if (context.first === true && context.firstMessageInstructions) {
    fixed.push(provenance.section('system', 'Delegation instructions', context.firstMessageInstructions))
  }
  const assembled = provenance.prepend([...fixed, ...conditional], prompt)
  if (fixed.length) assembled.fixedPrefixLength = fixed.length
  return assembled
}

// --null puts a NUL after the path so paths containing ':' still parse.
const findLocations = (needle, cwd) => new Promise((resolve) => {
  if (!cwd) return resolve([])
  execFile(
    'rg',
    ['--line-number', '--with-filename', '--no-heading', '--null', '--sort', 'path',
      '--fixed-strings', '--word-regexp', '--follow', '--', needle, cwd],
    { maxBuffer: 1024 * 1024 },
    (err, stdout) => resolve(String(stdout || '').split('\n').filter(Boolean).map((row) => {
      const [path, rest = ''] = row.split('\0')
      return `${path}:${rest.split(':')[0]}`
    }))
  )
})

const devIdPaths = async ([match, id], context) => {
  const locations = await findLocations(id, context.cwd)
  return locations.length ? prompts.render('devIdPaths', { match, files: locations.join(' ') }, context.provider, context) : match
}

const sessionIdPaths = ([match], context) => {
  const location = paths.locateSession(match)
  return location ? prompts.render('sessionIdPaths', { match, path: path.resolve(location.dir) }, context.provider, context) : match
}

const runIdPaths = ([match], context) => {
  const run = decodeRunReference(match)
  if (!run) return match
  let file
  let transcripts = ''
  try {
    if (run.kind === 'vision') {
      const record = require('../store/visionModeStore').locateRun(run.id)
      if (!record.state) return match
      file = path.resolve(record.file)
      transcripts = visionTranscripts(record.state).map(dir => ` ${dir}`).join('')
    } else {
      const store = require('../store/councilStore')
      const records = context.workspaceId ? store.forWorkspace(context.workspaceId) : store
      file = path.resolve(records.runFile(run.id))
      if (!fs.statSync(file).isFile()) return match
    }
  } catch {
    return match
  }
  return prompts.render('runIdPaths', { match, path: file, transcripts }, context.provider, context)
}

const chatIdPaths = async ([match], context) => {
  const file = await chatTranscript(match, context.preview)
  return file ? prompts.render('chatIdPaths', { match, path: file }, context.provider, context) : match
}

const trigger = (id) => TRIGGERS.find((item) => item.id === id)

// Applied in order. Patterns need the `g` flag; rewrite(match, context)
// resolves to the replacement text for that match. `trigger` supplies the
// pattern and scope.
const rules = [
  { name: 'devId', trigger: trigger('devIdPaths'), rewrite: devIdPaths },
  { name: 'sessionId', trigger: trigger('sessionIdPaths'), rewrite: sessionIdPaths },
  { name: 'runId', trigger: trigger('runIdPaths'), rewrite: runIdPaths },
  { name: 'chatId', trigger: trigger('chatIdPaths'), rewrite: chatIdPaths },
]
const applicableRules = triggered => rules.filter(rule => triggered.some(entry =>
  entry.id === rule.trigger.id && entry.effect === 'applied'))

// messageType is the incoming message's source, independent of execution mode.
const rewritePrompt = async (text, context = {}) => {
  if (typeof text !== 'string' || !text) return text
  return (await rewritePromptWithProvenance(provenance.supplied(text), context)).text
}

const userText = sections => sections.filter(part => ['user', 'rewritten'].includes(part.kind)).map(part => part.text).join('')

const trimPrompt = prompt => {
  const text = prompt.text.trim()
  if (text === prompt.text) return prompt
  const start = prompt.text.length - prompt.text.trimStart().length
  const parts = provenance.slice(prompt, start, start + text.length)
  const trimmed = provenance.assemble(parts, prompt)
  const rewritten = userText(parts)
  if (rewritten !== userText(prompt.sections)) trimmed.rewrittenText = rewritten
  return trimmed
}

// Use the same full-string matches and replacements as rewritePrompt. Section
// boundaries describe sources; they must never change regex matching behavior.
const evaluatePrompt = async (prompt, context = {}, { prepareOnly = false, rewriteInput } = {}) => {
  context = { diagramInput: require('./diagramTranscript').messageText({ ...prompt, triggerText: context.triggerText ?? prompt.triggerText }),
    messageType: prompt.messageType, triggerText: prompt.triggerText ?? prompt.originalText ?? prompt.text, ...context }
  const stripped = prompt.promptAutomationsParsed ? { prompt, matches: [] } : require('./automations').stripPrompt(prompt, context)
  let out = stripped.prompt
  if (!out.text.trim()) return { prompt: trimPrompt(out), triggered: [], highlights: [] }
  // Queue preparation only covers the text. Resolve instructions against
  // the original input and the live tools when the turn actually starts.
  let triggered = evaluateConditions(rewriteInput ?? out.text, context)
  if (rewriteInput != null) {
    return { prompt: prependFirstMessage(out, context, triggered), triggered, highlights: highlightsFor(triggered) }
  }
  const overlay = overlays.resolve(context)
  for (const { trigger: { id, patterns }, rewrite } of applicableRules(triggered)) {
    const selectedPatterns = overlay.triggers.get(id)?.patterns ?? patterns
    const candidates = selectedPatterns.flatMap(pattern => [...out.text.matchAll(new RegExp(pattern.source,
      pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`))]).filter(match => match[0])
      .sort((a, b) => a.index - b.index || b[0].length - a[0].length)
    const matches = []
    for (const match of candidates) if (!matches.length || match.index >= matches.at(-1).index + matches.at(-1)[0].length) matches.push(match)
    // A repeated reference should resolve to the same snapshot at every offset.
    const resolved = new Map()
    const replacements = await Promise.all(matches.map(match => {
      const key = JSON.stringify([...match])
      if (!resolved.has(key)) resolved.set(key, rewrite(match, context))
      return resolved.get(key)
    }))
    if (!matches.some((match, index) => replacements[index] !== match[0])) {
      triggered = triggered.filter(entry => entry.id !== id)
      continue
    }
    triggered = triggered.map(entry => entry.id === id ? {
      ...entry,
      matches: entry.matches.filter((_, index) => matches[index] && replacements[index] !== matches[index][0]),
    } : entry)
    const parts = []
    let last = 0
    matches.forEach((match, index) => {
      parts.push(...provenance.slice(out, last, match.index))
      const end = match.index + match[0].length
      const source = provenance.slice(out, match.index, end)
      if (replacements[index] === match[0]) parts.push(...source)
      else {
        const user = source.every(part => ['user', 'rewritten'].includes(part.kind))
        const kind = user ? 'rewritten' : source.every(part => part.kind === 'system') ? 'system' : 'context'
        parts.push(provenance.section(kind, user ? 'Rewritten user text' : 'Rewritten supplied context', replacements[index]))
      }
      last = end
    })
    parts.push(...provenance.slice(out, last, out.text.length))
    out = provenance.assemble(parts, out)
  }
  for (const rewrite of overlay.rewrites) {
    // A failing plugin rewrite is skipped so the turn still runs.
    try {
      const value = await rewrite(out, overlay.context)
      require('../sdk').validatePromptDocument(value)
      out = provenance.supplied(value.text, { ...out, ...value })
    } catch (error) {
      process.stdout.write(`[${new Date().toISOString()}] [plugins] skipped prompt rewrite from ${rewrite.file}: ${errorMessage(error)}\n`)
    }
  }
  // Match exact words and finish deterministic/plugin rewrites before speech rephrasing.
  // Preview evaluation never starts a rewrite agent.
  if (context.rewriteSpeech && out.speechToText) {
    out = await require('../harness/speechRewrite').rewriteSpeech(out, { signal: context.signal })
  }
  if (out.sections.some(part => part.kind === 'rewritten')) {
    out.rewrittenText = userText(out.sections)
  }
  // Keep draft highlight offsets relative to the input and trim before adding instructions.
  const trimmed = trimPrompt(out)
  return { prompt: prepareOnly ? trimmed : prependFirstMessage(trimmed, context, triggered), triggered, highlights: highlightsFor(triggered) }
}

const rewritePromptWithProvenance = async (prompt, context = {}, options) => (await evaluatePrompt(prompt, context, options)).prompt

module.exports = { rewritePrompt, rewritePromptWithProvenance, evaluatePrompt, rules }
