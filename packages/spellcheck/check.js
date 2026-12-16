const { parentPort } = require('node:worker_threads')
const { setImmediate: yieldToWorker } = require('node:timers/promises')
const { findTriggers } = require('../prompt-triggers/index.js')
const { findCandidates, findMechanicalFixes, matchCase } = require('./words.js')

const MAX_SUGGESTIONS = 5
const MAX_WORD_LENGTH = 32
const MAX_UNKNOWN_WORDS = 32
const MAX_MECHANICAL_FIXES = 128
const PROJECT_WORDS = new Set(['mcp', 'subagent'])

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
const applyFixes = (text, fixes, first, cancelled) => {
  if (!fixes.length) return text
  let out = text
  let counts = triggerCounts(out, first)
  for (const fix of fixes.sort((a, b) => b.start - a.start)) {
    if (cancelled()) return text
    const next = out.slice(0, fix.start) + fix.to + out.slice(fix.end)
    const nextCounts = triggerCounts(next, first)
    if (addsTrigger(counts, nextCounts)) continue
    out = next
    counts = nextCounts
  }
  return out
}

const findUnknown = async (candidates, fixes, cancelled) => {
  const unknown = []
  const suggestions = new Map()
  const spell = await loadSpell()
  for (const candidate of candidates) {
    if (cancelled() || unknown.length >= MAX_UNKNOWN_WORDS) break
    const { check, start, end } = candidate
    if (check.length > MAX_WORD_LENGTH || PROJECT_WORDS.has(check.toLowerCase())) continue
    if (fixes.some(fix => start < fix.end && end > fix.start)) continue
    if (!suggestions.has(check)) {
      if (spell.correct(check)) continue
      if (suggestions.size >= MAX_UNKNOWN_WORDS) break
      // Give closed ports and other requests a turn between expensive lookups.
      await yieldToWorker()
      if (cancelled()) break
      suggestions.set(check, spell.suggest(check).slice(0, MAX_SUGGESTIONS))
    }
    const options = suggestions.get(check)
    if (options.length) unknown.push({ ...candidate, suggestions: options })
  }
  return unknown
}

const checkText = async ({ text, first, ignore, deadline, port }) => {
  let closed = false
  port.once('close', () => { closed = true })
  const cancelled = () => closed || Date.now() >= deadline
  if (cancelled()) return text
  const options = { triggers: findTriggers(text, { first }), ignore }
  const fixes = findMechanicalFixes(text, options)
  if (fixes.length > MAX_MECHANICAL_FIXES || cancelled()) return text
  const candidates = findCandidates(text, options)
  const unknown = candidates.length ? await findUnknown(candidates, fixes, cancelled) : []
  if (cancelled()) return text
  if (unknown.length) {
    const picks = await new Promise(resolve => {
      port.once('close', () => resolve([]))
      port.once('message', resolve)
      port.postMessage({ words: unknown })
    })
    if (cancelled()) return text
    unknown.forEach(({ word, start, end, suggestions }, index) => {
      const pick = picks[index]
      if (!Number.isInteger(pick) || pick < 1 || pick > suggestions.length) return
      const to = matchCase(word, suggestions[pick - 1])
      if (to !== word) fixes.push({ start, end, from: word, to })
    })
  }
  return applyFixes(text, fixes, first, cancelled)
}

parentPort.on('message', async request => {
  try {
    const text = await checkText(request)
    request.port.postMessage({ text })
  } catch {
    request.port.postMessage({ text: request.text })
  } finally {
    request.port.close()
  }
})
