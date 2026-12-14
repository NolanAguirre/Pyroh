const wordSegmenter = new Intl.Segmenter('en', { granularity: 'word' })

const pronunciationSource = (sentence, dictionary = []) => {
  if (!dictionary.length) return sentence
  const entries = [...dictionary].sort((left, right) => right.phrase.length - left.phrase.length)
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const replacements = new Map(entries.map(({ phrase, sayAs }) => [phrase, sayAs]))
  // Match WaveNet's single-pass replacement rules while retaining original source spans.
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}_])(?:${entries.map(({ phrase }) => escape(phrase)).join('|')})(?![\\p{L}\\p{N}\\p{M}_])`, 'gu')
  const spans = []
  let cursor = 0
  const text = sentence.text.replace(pattern, (phrase, index) => {
    const replacement = replacements.get(phrase)
    spans.push(...sentence.spans.slice(cursor, index))
    const span = { start: sentence.spans[index].start, end: sentence.spans[index + phrase.length - 1].end }
    spans.push(...Array.from({ length: replacement.length }, () => span))
    cursor = index + phrase.length
    return replacement
  })
  spans.push(...sentence.spans.slice(cursor))
  return { text, spans }
}

const pauseWeight = text => Array.from(text).reduce((total, char) => {
  if (/[.!?…]/u.test(char)) return total + 1.2
  if (/[,;:—–\n]/u.test(char)) return total + 0.6
  return total
}, 0)

const createSpeechWords = (sentence, dictionary) => {
  if (sentence.kind === 'table') return { spokenText: sentence.text, estimate: () => [] }
  const { text, spans } = pronunciationSource(sentence, dictionary)
  const words = []
  let cursor = 0
  let totalWeight = 0
  for (const token of wordSegmenter.segment(text)) {
    if (!token.isWordLike) continue
    totalWeight += pauseWeight(text.slice(cursor, token.index))
    const weightStart = totalWeight
    totalWeight += 0.6 + 0.2 * Array.from(token.segment).length
    cursor = token.index + token.segment.length
    const start = spans[token.index].start
    const end = spans[cursor - 1].end
    const previous = words[words.length - 1]
    // Atomic narration and pronunciation replacements share one highlight range.
    if (previous && start < previous.end) {
      previous.end = Math.max(previous.end, end)
      previous.weightEnd = totalWeight
    } else {
      words.push({ start, end, weightStart, weightEnd: totalWeight })
    }
  }
  totalWeight += pauseWeight(text.slice(cursor))

  const estimate = ({ startTime, endTime, speechStartTime = startTime, speechEndTime = endTime }) => {
    // These are duration-weighted estimates, not acoustic or forced alignment.
    // Audio bounds already exclude outer pauses, so only weight pauses between words.
    const firstWeight = words[0]?.weightStart || 0
    const lastWeight = words[words.length - 1]?.weightEnd || totalWeight
    const timeAt = weight => Math.min(speechEndTime, Math.max(speechStartTime,
      speechStartTime + (speechEndTime - speechStartTime) * (weight - firstWeight) / (lastWeight - firstWeight)
    ))
    return words.map(({ start, end, weightStart, weightEnd }) => ({
      start,
      end,
      startTime: timeAt(weightStart),
      endTime: timeAt(weightEnd),
    }))
  }

  return { spokenText: text, estimate }
}

module.exports = createSpeechWords
