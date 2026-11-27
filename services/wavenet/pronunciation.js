const MAX_DICTIONARY_ENTRIES = 50
const MAX_DICTIONARY_LENGTH = 4096
const MAX_PHRASE_LENGTH = 120

const parsePitch = value => Number.isFinite(value) && value >= -20 && value <= 20 ? value : null

const parsePronunciationDictionary = value => {
  if (!Array.isArray(value) || value.length > MAX_DICTIONARY_ENTRIES) return null
  const entries = []
  const words = new Set()
  let length = 0
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
    const { phrase, sayAs } = entry
    if (typeof phrase !== 'string' || typeof sayAs !== 'string') return null
    if (!phrase.trim() || !sayAs.trim() || phrase !== phrase.trim() || sayAs !== sayAs.trim()) return null
    if (phrase.length > MAX_PHRASE_LENGTH || sayAs.length > MAX_PHRASE_LENGTH) return null
    if (/[\p{Cc}\p{Cs}]/u.test(phrase + sayAs) || words.has(phrase)) return null
    length += phrase.length + sayAs.length
    if (length > MAX_DICTIONARY_LENGTH) return null
    words.add(phrase)
    entries.push({ phrase, sayAs })
  }
  return entries
}

const dictionaryError = 'pronunciationDictionary must have at most 50 unique phrases with nonempty phrase and sayAs strings, each at most 120 characters (4096 characters total), without surrounding whitespace or control characters'

const applyPronunciation = (text, dictionary = []) => {
  if (!dictionary.length) return text
  const entries = [...dictionary].sort((left, right) => right.phrase.length - left.phrase.length)
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const replacements = new Map(entries.map(({ phrase, sayAs }) => [phrase, sayAs]))
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}_])(?:${entries.map(({ phrase }) => escape(phrase)).join('|')})(?![\\p{L}\\p{N}\\p{M}_])`, 'gu')
  // A callback keeps $ sequences literal, and one pass prevents recursive replacement.
  return text.replace(pattern, phrase => replacements.get(phrase))
}

module.exports = { parsePitch, parsePronunciationDictionary, dictionaryError, applyPronunciation }
