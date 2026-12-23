const createSpeechSource = require('./speechSource')

const isFilePath = (text) => {
  let value = text.trim().replace(/^<(.+)>$/, '$1').replace(/^(\*{1,2}|__)(.+)\1$/, '$2')
  value = value.replace(/^file:\/\/(?=\/)/i, '')
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value) || value.startsWith('//')) return false
  try { value = decodeURIComponent(value) } catch { /* Keep literal percent signs. */ }
  value = value.replace(/[.,;!?]+$/, '').replace(/(?::\d+(?::\d+)?(?:[-–—]\d+)?|#L\d+(?:C\d+)?(?:[-–—]L?\d+(?:C\d+)?)?)$/, '')
  return /\/[^/\r\n]+\.[a-z\d][a-z\d_-]*$/i.test(value) && !value.includes('\0')
}

const sanitizeSpeechText = async (prompt, withSource = false) => {
  const { mapSpeechLinks } = await import('./speechLinks.mjs')
  const { prepareSpeechMarkdown } = await import('./speechMarkdown.mjs')
  const labels = []
  const source = createSpeechSource(prompt)
  mapSpeechLinks(prepareSpeechMarkdown(prompt, source.edit), (label, destination) => {
    if (isFilePath(destination)) return isFilePath(label) ? '' : label
    const index = labels.push(label ? `link to ${label}` : 'link') - 1
    return `\uE000${index}\uE001`
  }, source.edit, source.protect, source.exclude)
  source.replace(/\*/g, '')
  // Remove whole citation groups, including separators between file references.
  const text = source.replace(/\(([^()\r\n]+)\)/g, (group, citations) => {
    const paths = citations.split(/\s*;\s*/)
    return paths.every(path => isFilePath(path.trim().replace(/^(`|"|')(.+)\1$/, '$2'))) ? '' : group
  })
  // Match the editor's path formats, keeping quoted paths and link destinations together.
  const tokens = /\[([^\]\n]*)\]\(([^)\n]+)\)|`([^`\n]+)`|<([^<>\n]+)>|"([^"\n]+)"|'([^'\n]+)'|[^\s`<>"'()[\]{}]+/g
  const edits = []
  let cursor = 0
  for (const match of text.matchAll(tokens)) {
    const value = match[2] || match[3] || match[4] || match[5] || match[6] || match[0]
    if (!isFilePath(value)) continue
    const replacement = match[2] && !isFilePath(match[1]) ? match[1] : ''
    let start = match.index
    let end = start + match[0].length
    const bare = match.slice(2).every((part) => part === undefined)
    if (bare) end -= (match[0].match(/[.,;!?]+$/) || [''])[0].length
    if (!replacement) {
      let left = start
      let right = end
      while (left > cursor && /\s/.test(text[left - 1])) left -= 1
      while (right < text.length && /\s/.test(text[right])) right += 1
      if (left > cursor && text[left - 1] === '(' && text[right] === ')') {
        start = left - 1
        end = right + 1
      }
    }
    edits.push({ start, end, replacement })
    cursor = end
  }
  source.edit(edits)
  source.replace(/[^\S\r\n]+/g, ' ')
  source.replace(/ +(?=[,.;!?])/g, '')
  source.replace(/^\s+|\s+$/g, '')
  source.replace(/\uE000(\d+)\uE001/g, (token, index) => labels[Number(index)] ?? token)
  source.replace(/`/g, '')
  return withSource ? source.snapshot() : source.snapshot().text
}

module.exports = sanitizeSpeechText
