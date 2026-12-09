const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' })

// Page processed speech only after resolving the complete raw source.
const speechPage = (source, cursor) => {
  const { text, spans, protectedRanges } = source
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor >= text.length) {
    throw Object.assign(new Error('cursor must identify a speech page'), { status: 400 })
  }
  const limit = Math.min(cursor + (cursor === 0 ? 400 : 800), text.length)
  // A cached sentence must never wait for an uncached sentence in the same page.
  const sentenceLimit = 1
  const safeBoundary = index => index === text.length || (
    !(/[\uD800-\uDBFF]/.test(text[index - 1]) && /[\uDC00-\uDFFF]/.test(text[index]))
    && spans[index - 1].end <= spans[index].start
    && !protectedRanges.some(range => spans[index - 1].end > range.start && spans[index].start < range.end)
  )
  let end = limit
  let sentences = 0
  let boundary = cursor
  // Segment the remaining text so a character cap cannot invent a sentence end.
  for (const sentence of sentenceSegmenter.segment(text.slice(cursor))) {
    const next = cursor + sentence.index + sentence.segment.length
    if (next > limit) break
    sentences += 1
    if (safeBoundary(next)) boundary = next
    if (sentences === sentenceLimit) {
      end = next
      break
    }
  }
  if (boundary > cursor) end = boundary
  else {
    let cut = end
    while (cut > cursor && (!safeBoundary(cut) || !/\s/.test(text[cut - 1]))) cut -= 1
    if (cut === cursor) {
      cut = end
      while (cut > cursor && !safeBoundary(cut)) cut -= 1
    }
    if (cut > cursor) end = cut
    else {
      // Keep an atomic replacement whole when it fits within the character cap.
      while (end < limit && !safeBoundary(end)) end += 1
      // Oversized atomic replacements still need bounded provider requests.
      if (/[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end -= 1
    }
  }
  return {
    source: { ...source, text: text.slice(cursor, end), spans: spans.slice(cursor, end) },
    nextCursor: end < text.length ? end : null,
  }
}

module.exports = speechPage
