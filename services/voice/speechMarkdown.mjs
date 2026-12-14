import { prepareSpeechTables } from './speechTables.mjs'

export const prepareSpeechMarkdown = (text, onEdits = () => {}) => {
  text = prepareSpeechTables(text, onEdits)
  let inQuote = false
  let offset = 0
  const edits = []

  const result = text.split(/\r?\n/).map(line => {
    const quote = line.match(/^ {0,3}(?:>[ \t]?)+/)
    const content = quote ? line.slice(quote[0].length) : line
    const prefix = quote && !inQuote && content.trim() ? 'Bullet Point. ' : ''
    inQuote = Boolean(quote) && (inQuote || Boolean(content.trim()))

    const heading = content.match(/^ {0,3}#{1,6}(?:[ \t]+|$)/)
    const prefixLength = (quote?.[0].length || 0) + (heading?.[0].length || 0)
    if (prefixLength) edits.push({ start: offset, end: offset + prefixLength, replacement: prefix + (heading ? 'Header. ' : '') })
    const closing = heading && content.slice(heading[0].length).match(/[ \t]+#+[ \t]*$/)
    if (closing) edits.push({ start: offset + line.length - closing[0].length, end: offset + line.length, replacement: '' })
    offset += line.length
    if (text[offset] === '\r') {
      edits.push({ start: offset, end: offset + 1, replacement: '' })
      offset += 1
    }
    offset += 1
    if (heading) {
      const title = content.slice(heading[0].length).replace(/[ \t]+#+[ \t]*$/, '')
      return `${prefix}Header. ${title}`
    }

    return prefix + content
  }).join('\n')
  onEdits(edits)
  return result
}
