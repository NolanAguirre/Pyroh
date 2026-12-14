const MAX_CHUNK_LENGTH = 1800
const MAX_SEGMENTS = 128
const speechSentences = require('./speechSentences')

const speechSegments = (source) => {
  const { text, spans, protectedRanges = [] } = source
  const segments = []
  const safeBoundary = index => {
    if (index <= 0 || index >= text.length) return true
    // Link labels and generated narration are atomic source replacements.
    if (spans[index - 1].end > spans[index].start) return false
    if (protectedRanges.some(range => spans[index - 1].end > range.start && spans[index].start < range.end)) return false
    return !(/[\uD800-\uDBFF]/.test(text[index - 1]) && /[\uDC00-\uDFFF]/.test(text[index]))
  }

  const append = (start, end, kind) => {
    while (start < end && /\s/.test(text[start])) start += 1
    while (end > start && /\s/.test(text[end - 1])) end -= 1
    if (start === end || !/[\p{L}\p{N}\p{S}]/u.test(text.slice(start, end))) return
    segments.push({ text: text.slice(start, end), spans: spans.slice(start, end), start: spans[start].start, end: spans[end - 1].end, ...(kind ? { kind } : {}) })
    if (segments.length > MAX_SEGMENTS) {
      throw Object.assign(new Error('text exceeds the limit of 128 spoken segments. Send shorter text'), { status: 413 })
    }
  }

  const appendSentence = (start, end) => {
    while (end - start > MAX_CHUNK_LENGTH) {
      const limit = start + MAX_CHUNK_LENGTH
      let cut = limit
      while (cut > start && (!safeBoundary(cut) || !/\s/.test(text[cut - 1]))) cut -= 1
      if (cut <= start + MAX_CHUNK_LENGTH / 2) {
        cut = limit
        while (cut > start && !safeBoundary(cut)) cut -= 1
      }
      // A long link label stays intact, even when it exceeds the preferred chunk size.
      if (cut === start) {
        cut = limit
        while (cut < end && !safeBoundary(cut)) cut += 1
      }
      append(start, cut)
      start = cut
    }
    append(start, end)
  }

  let start = 0
  for (const sentence of speechSentences(source)) {
    const { end, kind } = sentence
    if (kind) {
      if (start < sentence.start) appendSentence(start, sentence.start)
      append(sentence.start, end, kind)
      start = end
      continue
    }
    if (!safeBoundary(end)) continue
    appendSentence(start, end)
    start = end
  }
  return segments
}

module.exports = speechSegments
