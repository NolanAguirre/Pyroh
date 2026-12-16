const { findTriggers } = require('../../../packages/prompt-triggers/index.js')
const { findCandidates, findMechanicalFixes, matchCase } = require('./words')
const { runJob } = require('./queue')
const remote = require('./remote')

const MAX_SUGGESTIONS = 5
const PROJECT_WORDS = new Set(['mcp', 'subagent'])
const PICK_INSTRUCTION = [
  'You fix typos in messages a developer types to a coding assistant.',
  'Pick 0 if the word is intentional (such as a name, technical term or slang) or no option fits.',
  'Otherwise pick the numbered suggestion the developer meant. Reply with the number only.',
].join(' ')

let spellPromise = null

// dictionary-en is ESM-only, so it loads through a dynamic import once.
const loadSpell = () => {
  spellPromise ??= (async () => {
    const nspell = require('nspell')
    const { default: dictionary } = await import('dictionary-en')
    const spell = nspell(dictionary)
    spell.add('MCP')
    for (const word of PROJECT_WORDS) spell.add(word)
    return spell
  })()
  return spellPromise
}

const triggerCounts = (text, first) => {
  const counts = new Map()
  for (const match of findTriggers(text, { first })) counts.set(match.id, (counts.get(match.id) || 0) + 1)
  return counts
}

const addsTrigger = (before, after) => {
  for (const [id, count] of after) if (count > (before.get(id) || 0)) return true
  return false
}

// Right to left keeps earlier offsets valid. Each fix is checked against the
// text as it stands, and dropped if it would make a trigger start firing.
const applyFixes = (text, fixes, first) => {
  let out = text
  let counts = triggerCounts(out, first)
  const applied = []
  for (const fix of [...fixes].sort((a, b) => b.start - a.start)) {
    const next = out.slice(0, fix.start) + fix.to + out.slice(fix.end)
    const nextCounts = triggerCounts(next, first)
    if (addsTrigger(counts, nextCounts)) continue
    out = next
    counts = nextCounts
    applied.unshift(fix)
  }
  return { text: out, fixes: applied }
}

const pickRemotely = async (words, timeoutMs, signal) => {
  const deadline = Date.now() + timeoutMs
  const picks = []
  try {
    for (const { word, before, after, suggestions } of words) {
      const context = [before, `[${word}]`, after].filter(Boolean).join(' ')
      const options = suggestions.map((suggestion, index) => `${index + 1} = ${suggestion}`)
      const prompt = [`Context: ${context}`, `Word: ${word}`, 'Options:', '0 = No change', ...options].join('\n')
      const messages = [{ role: 'system', content: PICK_INSTRUCTION }, { role: 'user', content: prompt }]
      const answer = (await remote.generate(messages, 3, deadline - Date.now(), signal)).trim()
      picks.push(/^\d+$/.test(answer) ? Number(answer) : 0)
    }
    return { picks }
  } catch (error) {
    if (!signal?.aborted) console.error('spellcheck selection failed:', error.message)
    return null
  }
}

const checkText = async (text, { triggers, ignore, first = true, timeoutMs, signal }) => {
  const fixes = findMechanicalFixes(text, { triggers, ignore })
  const spell = await loadSpell()
  const unknown = findCandidates(text, { triggers, ignore })
    .filter((c) => !fixes.some((fix) => c.start < fix.end && c.end > fix.start))
    .filter((c) => !PROJECT_WORDS.has(c.check.toLowerCase()) && !spell.correct(c.check))
    .map((c) => ({ ...c, suggestions: spell.suggest(c.check).slice(0, MAX_SUGGESTIONS) }))
    .filter((c) => c.suggestions.length)
  if (!unknown.length) return applyFixes(text, fixes, first)

  const words = unknown.map(({ word, before, after, suggestions }) => ({ word, before, after, suggestions }))
  const result = remote.enabled ? await pickRemotely(words, timeoutMs, signal) : await runJob(words, timeoutMs)
  const picks = Array.isArray(result?.picks) ? result.picks : []

  unknown.forEach((c, i) => {
    const pick = picks[i]
    if (!Number.isInteger(pick) || pick < 1 || pick > c.suggestions.length) return
    const to = matchCase(c.word, c.suggestions[pick - 1])
    if (to !== c.word) fixes.push({ start: c.start, end: c.end, from: c.word, to })
  })
  return applyFixes(text, fixes, first)
}

module.exports = { checkText, loadSpell }
