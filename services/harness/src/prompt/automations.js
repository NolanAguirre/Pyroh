const path = require('path')
const config = require('../config')
const { readJson, writeJson } = require('../store/jsonFile')
const provenance = require('./provenance')

const events = Object.freeze([
  { id: 'started', label: 'Run started' },
  { id: 'completed', label: 'Run completed' },
  { id: 'failed', label: 'Run failed' },
  { id: 'cancelled', label: 'Run cancelled' },
].map(event => Object.freeze(event)))
const argumentTypes = Object.freeze(['word', 'number', 'text'])
const MAX_RULES = 100
const MAX_PROMPT = 1048576
const MAX_MATCHES = 100
const controls = /[\u0000-\u001f\u007f-\u009f]/u
const wordCharacter = /[\p{L}\p{N}\p{M}_-]/u
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u
const fail = message => Object.assign(new Error(message), { status: 400 })
const keys = (value, allowed, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail(`${label} must be an object`)
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw fail(`Unknown ${label} field: ${key}`)
  }
}
const string = (value, label, maximum, empty = false) => {
  if (typeof value !== 'string' || value.length > maximum || (!empty && !value.trim()) || controls.test(value)) {
    throw fail(`${label} must be ${empty ? '' : 'nonempty '}text of at most ${maximum} characters without control characters`)
  }
  return value
}
const identifier = (value, label) => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u.test(value) ||
    ['__proto__', 'prototype', 'constructor'].includes(value)) throw fail(`Invalid ${label}`)
  return value
}
const normalizeRule = (id, body) => {
  identifier(id, 'rule id')
  keys(body, ['id', 'name', 'phrase', 'enabled', 'event', 'arguments', 'program', 'argv', 'timeoutMs'], 'rule')
  if (body.id !== undefined && body.id !== id) throw fail('Rule id must match the URL id')
  const name = string(body.name, 'name', 100).trim()
  const phrase = string(body.phrase, 'phrase', 160).trim()
  if (/[{}]/u.test(phrase)) throw fail('phrase must be literal text without braces')
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw fail('enabled must be a boolean')
  if (!events.some(event => event.id === body.event)) throw fail('Unknown event')
  const definitions = body.arguments === undefined ? [] : body.arguments
  if (!Array.isArray(definitions) || definitions.length > 16) throw fail('arguments must be an array of at most 16 entries')
  const names = new Set()
  const args = definitions.map((argument, index) => {
    keys(argument, ['name', 'type'], 'argument')
    const name = identifier(argument.name, 'argument name')
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/u.test(name)) throw fail('Argument names must start with a letter and contain only letters, digits, and underscores')
    if (names.has(name)) throw fail('Argument names must be unique')
    names.add(name)
    if (!argumentTypes.includes(argument.type)) throw fail('Unknown argument type')
    if (argument.type === 'text' && index !== definitions.length - 1) throw fail('A text argument must be final')
    return { name, type: argument.type }
  })
  const program = string(body.program, 'program', 1024)
  // A program is a literal executable name/path, never a shell command or template.
  if (program !== program.trim() || program.startsWith('-') || /[{}\s;&|<>`$]/u.test(program)) {
    throw fail('program must be a literal executable name or path without whitespace or shell syntax')
  }
  if (!Array.isArray(body.argv) || body.argv.length > 64) throw fail('argv must be an array of at most 64 strings')
  const argv = body.argv.map(value => {
    const template = string(value, 'argv entry', 8192, true)
    const remainder = template.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/gu, (_match, name) => {
      if (!names.has(name)) throw fail(`Unknown argument placeholder: ${name}`)
      return ''
    })
    if (/[{}]/u.test(remainder)) throw fail('Malformed argv placeholder: use {argumentName}')
    return template
  })
  if (argv.reduce((total, value) => total + value.length, 0) > 65536) throw fail('argv exceeds 65536 characters')
  const timeoutMs = body.timeoutMs === undefined ? 30000 : body.timeoutMs
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000) {
    throw fail('timeoutMs must be an integer between 1 and 300000')
  }
  return { id, name, phrase, enabled: body.enabled === undefined ? true : body.enabled,
    event: body.event, arguments: args, program, argv, timeoutMs }
}
const file = writeDir => path.join(writeDir, 'prompt-automations.json')
const listRules = (writeDir = config.writeDir) => {
  const stored = readJson(file(writeDir), { rules: [] })
  keys(stored, ['rules'], 'automation configuration')
  if (!Array.isArray(stored.rules) || stored.rules.length > MAX_RULES) throw fail(`Configuration must contain at most ${MAX_RULES} rules`)
  const rules = stored.rules.map(rule => normalizeRule(rule?.id, rule))
  const ids = new Set()
  const phrases = new Set()
  for (const rule of rules) {
    const phrase = rule.phrase.toLowerCase()
    if (ids.has(rule.id) || phrases.has(phrase)) throw fail('Duplicate rule id or ambiguous phrase')
    ids.add(rule.id)
    phrases.add(phrase)
  }
  return rules
}
const saveRule = (id, body, writeDir = config.writeDir) => {
  const rule = normalizeRule(id, body)
  const rules = listRules(writeDir)
  if (rules.some(entry => entry.id !== id && entry.phrase.toLowerCase() === rule.phrase.toLowerCase())) {
    throw fail('A rule already uses this phrase (case insensitive)')
  }
  const index = rules.findIndex(entry => entry.id === id)
  if (index === -1) {
    if (rules.length >= MAX_RULES) throw fail(`At most ${MAX_RULES} rules are allowed`)
    rules.push(rule)
  } else rules[index] = rule
  writeJson(file(writeDir), { rules })
  return rule
}
const deleteRule = (id, writeDir = config.writeDir) => {
  identifier(id, 'rule id')
  const rules = listRules(writeDir)
  const remaining = rules.filter(rule => rule.id !== id)
  if (remaining.length !== rules.length) writeJson(file(writeDir), { rules: remaining })
  return { ok: true }
}

const parseArguments = (text, start, definitions) => {
  let end = start
  const values = {}
  for (const definition of definitions) {
    const separator = /^[ \t]+/u.exec(text.slice(end))
    if (!separator) return null
    end += separator[0].length
    let value
    if (definition.type === 'text') {
      const quote = text[end]
      if (quote === '"' || quote === "'") {
        const from = ++end
        let closed = false
        while (end < text.length && text[end] !== '\n' && text[end] !== '\r') {
          if (text[end] === '\\' && end + 1 < text.length && !/[\r\n]/u.test(text[end + 1])) end += 2
          else if (text[end] === quote) {
            value = text.slice(from, end++)
            closed = true
            break
          } else end += 1
        }
        if (!closed || (end < text.length && !/\s/u.test(text[end]))) return null
      } else {
        value = /^[^\r\n]*/u.exec(text.slice(end))[0].trimEnd()
        if (!value) return null
        end += value.length
      }
    } else {
      value = /^[^\s]+/u.exec(text.slice(end))?.[0]
      if (!value) return null
      if (definition.type === 'word' && !/^[\p{L}\p{N}\p{M}_-]+$/u.test(value)) return null
      if (definition.type === 'number' && (!numeric.test(value) || !Number.isFinite(Number(value)))) return null
      end += value.length
    }
    if (value.length > 8192 || controls.test(value)) return null
    // Keep the user's literal spelling, including numeric spelling and backslashes.
    values[definition.name] = value
  }
  return { end, arguments: values }
}
const scan = (text, rules) => {
  if (text.length > MAX_PROMPT) throw fail(`Prompt text exceeds ${MAX_PROMPT} characters`)
  const prefix = /automatically[ \t]+run[ \t]+/giu
  const matches = []
  for (const found of text.matchAll(prefix)) {
    const start = found.index
    if ((start > 0 && wordCharacter.test(text[start - 1])) ||
      (matches.length && start < matches[matches.length - 1].end)) continue
    const phraseStart = start + found[0].length
    // Select the longest known phrase before parsing arguments. A failed longer
    // command must never fall back to a shorter rule with different behavior.
    const rule = rules.find(entry => {
      const end = phraseStart + entry.phrase.length
      return text.slice(phraseStart, end).toLowerCase() === entry.phrase.toLowerCase() &&
        (end === text.length || !wordCharacter.test(text[end]))
    })
    if (!rule) continue
    const parsed = parseArguments(text, phraseStart + rule.phrase.length, rule.arguments)
    if (!parsed) continue
    if (matches.length >= MAX_MATCHES) throw fail(`At most ${MAX_MATCHES} automation commands are allowed`)
    matches.push({ ruleId: rule.id, rule, arguments: parsed.arguments,
      start, end: parsed.end, text: text.slice(start, parsed.end) })
  }
  return matches
}
const removeMatches = (text, matches) => {
  let from = 0
  const parts = []
  for (const match of matches) {
    parts.push(text.slice(from, match.start))
    from = match.end
  }
  parts.push(text.slice(from))
  return parts.join('')
}
// Call before rewrites. Commands and captures are returned separately and are
// never attached to a prompt document. Rewritten/generated sections cannot fire.
const stripPrompt = (promptDocument, context = {}) => {
  if (!promptDocument || typeof promptDocument.text !== 'string') throw fail('A prompt document with text is required')
  const prompt = provenance.supplied(promptDocument.text, promptDocument)
  if ((context.messageType ?? prompt.messageType) !== 'user') return { prompt, matches: [] }
  if (prompt.text.length > MAX_PROMPT) throw fail(`Prompt text exceeds ${MAX_PROMPT} characters`)
  const rules = listRules(context.writeDir ?? config.writeDir).sort((left, right) => right.phrase.length - left.phrase.length)
  const ranges = []
  let offset = 0
  let userStart = 0
  let userText = ''
  const collect = () => {
    for (const match of scan(userText, rules)) ranges.push({ ...match, start: userStart + match.start, end: userStart + match.end })
    userText = ''
  }
  for (const part of prompt.sections) {
    if (part.kind === 'user') {
      if (!userText) userStart = offset
      userText += part.text
    } else collect()
    offset += part.text.length
  }
  collect()
  if (ranges.length > MAX_MATCHES) throw fail(`At most ${MAX_MATCHES} automation commands are allowed`)
  const parts = []
  let from = 0
  for (const match of ranges) {
    parts.push(...provenance.slice(prompt, from, match.start))
    from = match.end
  }
  parts.push(...provenance.slice(prompt, from, prompt.text.length))
  const sanitized = provenance.assemble(parts, prompt)
  // Metadata can be reused by later rewrites. Scrub it independently, without
  // treating it as a source of runtime matches or copying captures into it.
  for (const key of ['originalText', 'rewrittenText']) {
    if (typeof sanitized[key] === 'string') sanitized[key] = removeMatches(sanitized[key], scan(sanitized[key], rules))
  }
  // Disabled rules still strip their known syntax, but cannot schedule work.
  return { prompt: sanitized, matches: ranges.filter(match => match.rule.enabled) }
}

module.exports = { listRules, saveRule, deleteRule, events, argumentTypes, stripPrompt }
