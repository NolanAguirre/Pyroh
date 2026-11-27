const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' })

// Page processed speech only after resolving the complete raw source.
const speechPage = (source, cursor) => {
  const { text, spans, protectedRanges } = source
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor >= text.length) {
    throw Object.assign(new Error('cursor must identify a speech page'), { status: 400 })
  }
  const limit = Math.min(cursor + 4000, text.length)
  const safeBoundary = index => index === text.length || (
    spans[index - 1].end <= spans[index].start
    && !protectedRanges.some(range => spans[index - 1].end > range.start && spans[index].start < range.end)
  )
  let end = limit
  let sentences = 0
  let boundary = cursor
  for (const sentence of sentenceSegmenter.segment(text.slice(cursor, limit))) {
    const next = cursor + sentence.index + sentence.segment.length
    if (!safeBoundary(next)) continue
    sentences += 1
    if (next < limit || limit === text.length) boundary = next
    if (sentences === 64) {
      end = next
      break
    }
  }
  if (end === limit && limit < text.length) {
    if (boundary > cursor + 2000) end = boundary
    else {
      let cut = limit
      while (cut > cursor && (!safeBoundary(cut) || !/\s/.test(text[cut - 1]))) cut -= 1
      if (cut > cursor) end = cut
    }
    // Oversized atomic replacements still need bounded provider requests.
    if (/[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end -= 1
  }
  return {
    source: { text: text.slice(cursor, end), spans: spans.slice(cursor, end), protectedRanges },
    nextCursor: end < text.length ? end : null,
  }
}

module.exports = speechPage
