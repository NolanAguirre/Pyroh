const isSeparatorRow = line => /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/.test(line)

const isTableRow = line => {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return false
  const body = trimmed.replace(/^\|/, '').replace(/\|$/, '')
  return body.split('|').length >= 2
}

const fenceOpen = line => line.match(/^(\s*)(`{3,}|~{3,})(.*)$/)?.[2]

const fenceClose = (line, marker) => {
  const close = line.match(/^\s*(`{3,}|~{3,})\s*$/)?.[1]
  return Boolean(close && close[0] === marker[0] && close.length >= marker.length)
}

// Match AIOutput's table blocks, retaining every original row and CRLF offset.
export const prepareSpeechTables = (text, onEdits = () => {}) => {
  let offset = 0
  const lines = text.split('\n').map(raw => {
    const line = { text: raw.replace(/\r$/, ''), start: offset, end: offset + raw.length }
    offset += raw.length + 1
    return line
  })
  const edits = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    const marker = fenceOpen(line.text)
    if (marker) {
      index += 1
      while (index < lines.length && !fenceClose(lines[index].text, marker)) index += 1
      if (index < lines.length) index += 1
      continue
    }
    if (!isTableRow(line.text) || index + 1 >= lines.length || !isSeparatorRow(lines[index + 1].text)) {
      index += 1
      continue
    }
    let end = index + 2
    while (end < lines.length && !fenceOpen(lines[end].text) && isTableRow(lines[end].text) && !isSeparatorRow(lines[end].text)) end += 1
    edits.push({ start: line.start, end: lines[end - 1].end, replacement: 'see table', kind: 'table' })
    index = end
  }
  const pieces = []
  let cursor = 0
  for (const edit of edits) {
    pieces.push(text.slice(cursor, edit.start), edit.replacement)
    cursor = edit.end
  }
  pieces.push(text.slice(cursor))
  onEdits(edits)
  return pieces.join('')
}
