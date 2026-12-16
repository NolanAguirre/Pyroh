const { generate } = require('./generate.js')

const PICK_INSTRUCTION = [
  'You fix typos in messages a developer types to a coding assistant.',
  'Pick 0 if the word is intentional (such as a name, technical term or slang) or no option fits.',
  'Otherwise pick the numbered suggestion the developer meant. Reply with the number only.',
].join(' ')

const pick = async ({ word, before, after, suggestions }, { url, deadline, signal }) => {
  const context = [before, `[${word}]`, after].filter(Boolean).join(' ')
  const options = suggestions.map((suggestion, index) => `${index + 1} = ${suggestion}`)
  const prompt = [`Context: ${context}`, `Word: ${word}`, 'Options:', '0 = No change', ...options].join('\n')
  const messages = [{ role: 'system', content: PICK_INSTRUCTION }, { role: 'user', content: prompt }]
  const answer = (await generate({ url, messages, maxNewTokens: 3, deadline, signal })).trim()
  const selection = /^\d+$/.test(answer) ? Number(answer) : 0
  return selection >= 1 && selection <= suggestions.length ? selection : 0
}

const pickWords = async (words, options) => {
  const picks = []
  try {
    for (const word of words) {
      if (options.signal.aborted || Date.now() >= options.deadline) return []
      picks.push(await pick(word, options))
    }
    return picks
  } catch (error) {
    // Discard an incomplete batch. Mechanical edits are still safe to apply.
    if (!options.signal.aborted) console.error('spellcheck selection failed:', error.message)
    return []
  }
}

module.exports = { pickWords }
