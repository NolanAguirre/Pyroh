const renderedSpeechText = element => {
  if (!element) return ''
  const read = node => {
    if (node.nodeType === 3) return node.textContent || ''
    if (node.nodeType !== 1 || node.hidden || node.getAttribute('aria-hidden') === 'true') return ''
    if (['BUTTON', 'SCRIPT', 'STYLE'].includes(node.tagName)) return ''
    const text = Array.from(node.childNodes, read).join('')
    if (node.tagName === 'A') {
      const label = text.trim().replace(/[\\[\]]/g, '\\$&')
      return label ? `[${label}](speech-link)` : ''
    }
    if (node.tagName === 'BR') return '\n'
    if (['DIV', 'P', 'LI', 'PRE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'TR'].includes(node.tagName)) return `${text}\n`
    if (['TD', 'TH'].includes(node.tagName)) return `${text} `
    return text
  }
  return read(element).trim()
}

export default renderedSpeechText
