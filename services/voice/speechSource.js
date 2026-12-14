const createSpeechSource = source => {
  let text = source
  let spans = Array.from({ length: source.length }, (_, start) => ({ start, end: start + 1 }))
  const protectedRanges = []
  const highlightExclusions = []
  const sentenceRanges = []

  // Edits use offsets in the current text. Replacements retain their source range.
  const edit = edits => {
    const pieces = []
    const nextSpans = []
    let cursor = 0
    for (const { start, end, replacement, kind } of edits) {
      pieces.push(text.slice(cursor, start), replacement)
      for (const span of spans.slice(cursor, start)) nextSpans.push(span)
      const span = {
        start: spans[start]?.start ?? source.length,
        end: spans[end - 1]?.end ?? spans[start]?.start ?? source.length,
      }
      if (kind) sentenceRanges.push({ ...span, kind })
      replacement.split('').forEach(() => nextSpans.push(span))
      cursor = end
    }
    pieces.push(text.slice(cursor))
    for (const span of spans.slice(cursor)) nextSpans.push(span)
    text = pieces.join('')
    spans = nextSpans
    return text
  }

  const replace = (pattern, render) => {
    const edits = []
    text.replace(pattern, (...args) => {
      const match = args[0]
      const start = args[args.length - 2]
      edits.push({ start, end: start + match.length, replacement: typeof render === 'string' ? render : render(...args) })
      return match
    })
    return edit(edits)
  }

  const protect = (start, end) => {
    if (end > start) protectedRanges.push({ start: spans[start].start, end: spans[end - 1].end })
  }

  const exclude = (start, end) => {
    if (end > start) highlightExclusions.push({ start: spans[start].start, end: spans[end - 1].end })
  }

  const snapshot = () => ({ text, spans, protectedRanges, sentenceRanges, sourceLength: source.length,
    highlightExclusions: [...highlightExclusions].sort((left, right) => left.start - right.start) })
  return { edit, replace, protect, exclude, snapshot }
}

module.exports = createSpeechSource
