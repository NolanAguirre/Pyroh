const unescapeMarkdown = value => value.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1')
const referenceKey = value => unescapeMarkdown(value).trim().replace(/\s+/g, ' ').toLowerCase()

const closingBracket = (text, start, open, close) => {
  let depth = 1
  let index = start + 1
  let angle = false
  let quote = ''
  while (index < text.length) {
    const char = text[index]
    if (char === '\\') {
      index += 2
      continue
    }
    if (open === '(') {
      if (angle) {
        if (char === '>') angle = false
        index += 1
        continue
      }
      if (quote) {
        if (char === quote) quote = ''
        index += 1
        continue
      }
      if (char === '<') angle = true
      if ((char === '"' || char === "'") && /\s/.test(text[index - 1])) quote = char
    }
    if (!angle && !quote) {
      if (char === open) depth += 1
      if (char === close) depth -= 1
      if (depth === 0) return index
    }
    index += 1
  }
  return -1
}

// Resolve references from the full source before paging speech.
export const mapSpeechLinks = (source, render, onEdits = () => {}, protect = () => {}, exclude = () => {}) => {
  const references = new Set()
  const definitions = []
  const text = source.replace(/^ {0,3}\[((?:\\.|[^\]\\\n])+)\]:[ \t]*(?:<[^>\n]*>|\S+)[^\n]*(?:\n[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^\n]*\))[ \t]*)?/gm, (definition, key, start) => {
    references.add(referenceKey(key))
    definitions.push({ start, end: start + definition.length, replacement: '' })
    exclude(start, start + definition.length)
    return ''
  })
  onEdits(definitions)
  const links = []
  let result = ''
  let index = 0
  while (index < text.length) {
    if (text[index] === '\\' && index + 1 < text.length) {
      result += text.slice(index, index + 2)
      index += 2
      continue
    }
    const image = text[index] === '!' && text[index + 1] === '['
    const start = image ? index + 1 : index
    if (text[start] !== '[') {
      result += text[index]
      index += 1
      continue
    }
    const close = closingBracket(text, start, '[', ']')
    if (close < 0) {
      result += text[index]
      index += 1
      continue
    }
    const label = text.slice(start + 1, close)
    let end = close + 1
    let linked = false
    let destination = ''
    if (text[end] === '(') {
      const destinationEnd = closingBracket(text, end, '(', ')')
      // A read-aloud snapshot may end while a streamed destination is incomplete.
      end = destinationEnd < 0 ? (text.indexOf('\n', end) < 0 ? text.length : text.indexOf('\n', end)) : destinationEnd + 1
      destination = text.slice(close + 2, destinationEnd < 0 ? end : destinationEnd).trim()
        .replace(/\s+(?:"[^"]*"|'[^']*'|\([^()]*\))$/, '')
      linked = true
    } else if (text[end] === '[') {
      const referenceEnd = closingBracket(text, end, '[', ']')
      if (referenceEnd >= 0) protect(index, referenceEnd + 1)
      if (referenceEnd >= 0 && references.has(referenceKey(text.slice(end + 1, referenceEnd) || label))) {
        end = referenceEnd + 1
        linked = true
      }
    } else if (references.has(referenceKey(label))) linked = true
    protect(index, end)
    if (linked) {
      exclude(index, start + 1)
      exclude(close, end)
      const replacement = image ? speechLinkLabel(label) : render(speechLinkLabel(label), destination)
      result += replacement
      links.push({ start: index, end, replacement })
      index = end
    } else {
      result += text[index]
      index += 1
    }
  }
  onEdits(links)
  return result
}

export const speechLinkLabel = label => unescapeMarkdown(label)
  .replace(/[`*]/g, '')
  .replace(/__([^_]+)__/g, '$1')
  .replace(/\s+/g, ' ')
  .trim()
