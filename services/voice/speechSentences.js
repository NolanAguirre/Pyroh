const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' })

// Explicit source ranges form standalone sentences, even without punctuation.
const speechSentences = ({ text, spans, sentenceRanges = [] }) => {
  const sentences = []
  const append = (start, end) => {
    for (const sentence of sentenceSegmenter.segment(text.slice(start, end))) {
      sentences.push({ start: start + sentence.index, end: start + sentence.index + sentence.segment.length })
    }
  }
  let cursor = 0
  let offset = 0
  for (const range of sentenceRanges) {
    while (offset < spans.length && spans[offset].end <= range.start) offset += 1
    const start = offset
    while (offset < spans.length && spans[offset].start < range.end) offset += 1
    if (start === offset) continue
    append(cursor, start)
    sentences.push({ start, end: offset, kind: range.kind })
    cursor = offset
  }
  append(cursor, text.length)
  return sentences
}

module.exports = speechSentences
