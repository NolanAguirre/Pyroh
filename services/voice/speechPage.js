const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' })

// Page processed speech only after resolving the complete raw source.
const speechPage = (source, cursor) => {
  const { text, spans, protectedRanges } = source
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor >= text.length) {
    throw Object.assign(new Error('cursor must identify a speech page'), { status: 400 })
  }
  const remainingText = text.slice(cursor)
  const firstSpokenIndex = remainingText.search(/\S/)
  if (firstSpokenIndex === -1) {
    throw Object.assign(new Error('cursor must identify a speech page'), { status: 400 })
  }
  // Skip blank lines before applying the cap so every page includes spoken text.
  const start = cursor + firstSpokenIndex
  const limit = Math.min(start + (cursor === 0 ? 400 : 800), text.length)
  // A cached sentence must never wait for an uncached sentence in the same page.
  const sentenceLimit = 1
  const safeBoundary = index => index === text.length || (
    !(/[\uD800-\uDBFF]/.test(text[index - 1]) && /[\uDC00-\uDFFF]/.test(text[index]))
    && spans[index - 1].end <= spans[index].start
    && !protectedRanges.some(range => spans[index - 1].end > range.start && spans[index].start < range.end)
  )
  let end = limit
  let sentences = 0
  let boundary = start
  // Segment the remaining text so a character cap cannot invent a sentence end.
  for (const sentence of sentenceSegmenter.segment(text.slice(start))) {
    const next = start + sentence.index + sentence.segment.length
    if (next > limit) break
    sentences += 1
    if (safeBoundary(next)) boundary = next
    if (sentences === sentenceLimit) {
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
      // Keep an atomic replacement whole when it fits within the character cap.
      while (end < limit && !safeBoundary(end)) end += 1
      // Oversized atomic replacements still need bounded provider requests.
      if (/[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end -= 1
    }
  }
  const nextSpokenIndex = text.slice(end).search(/\S/)
  return {
    source: { ...source, text: text.slice(start, end), spans: spans.slice(start, end) },
    nextCursor: nextSpokenIndex === -1 ? null : end + nextSpokenIndex,
  }
}

module.exports = speechPage
