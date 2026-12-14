const speechSentences = require('./speechSentences')
const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' })

const nextSpokenStart = (text, cursor) => {
  for (const sentence of sentenceSegmenter.segment(text.slice(cursor))) {
    // Match speechSegments so punctuation-only pages never reach synthesis.
    if (!/[\p{L}\p{N}\p{S}]/u.test(sentence.segment)) continue
    return cursor + sentence.index + sentence.segment.search(/\S/)
  }
  return -1
}

// Page processed speech only after resolving the complete raw source.
const speechPage = (source, cursor) => {
  const { text, spans, protectedRanges, sourceLength } = source
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor >= sourceLength) {
    throw Object.assign(new Error('cursor must identify a speech page'), { status: 400 })
  }
  // Resume inside a replacement at its beginning, or after removed source text.
  const offset = spans.findIndex(span => span.end > cursor || span.start >= cursor)
  const start = offset === -1 ? -1 : nextSpokenStart(text, offset)
  if (start === -1) {
    throw Object.assign(new Error('cursor must identify a speech page'), { status: 400 })
  }
  // Skip blank lines and punctuation-only sentences before applying the cap.
  const limit = Math.min(start + (cursor === 0 ? 400 : 800), text.length)
  // A cached sentence must never wait for an uncached sentence in the same page.
  const sentenceLimit = 1
  const safeBoundary = index => index === text.length || (
    !(/[\uD800-\uDBFF]/.test(text[index - 1]) && /[\uDC00-\uDFFF]/.test(text[index]))
    && spans[index - 1].end <= spans[index].start
    && spans[index - 1].start < spans[index].start
    && !protectedRanges.some(range => spans[index - 1].end > range.start && spans[index].start < range.end)
  )
  let end = limit
  let sentences = 0
  let boundary = start
  // Segment the remaining text so a character cap cannot invent a sentence end.
  for (const sentence of speechSentences({ ...source, text: text.slice(start), spans: spans.slice(start) })) {
    const next = start + sentence.end
    if (next > limit) break
    sentences += 1
    if (!safeBoundary(next)) continue
    boundary = next
    if (sentences >= sentenceLimit) {
      end = next
      break
    }
  }
  if (boundary > start) end = boundary
  else {
    let cut = end
    while (cut > start && (!safeBoundary(cut) || !/\s/.test(text[cut - 1]))) cut -= 1
    if (cut === start) {
      cut = end
      while (cut > start && !safeBoundary(cut)) cut -= 1
    }
    if (cut > start) end = cut
    else {
      // An original-text cursor cannot resume partway through an atomic replacement.
      while (end < text.length && !safeBoundary(end)) end += 1
    }
  }
  const nextSpokenIndex = nextSpokenStart(text, end)
  return {
    source: { ...source, text: text.slice(start, end), spans: spans.slice(start, end) },
    nextCursor: nextSpokenIndex === -1 ? null : spans[nextSpokenIndex].start,
  }
}

module.exports = speechPage
