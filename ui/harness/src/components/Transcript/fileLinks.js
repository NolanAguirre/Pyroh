import { fromMarkdown } from 'mdast-util-from-markdown'

const mapFileLinks = (text, render) => {
  if (!/file:\/\/\//i.test(text)) return text

  let result = ''
  let offset = 0
  const visit = (node) => {
    if (node.type !== 'link') {
      node.children?.forEach(visit)
      return
    }
    if (!/^file:\/\/\/(?!\/)/i.test(node.url)) return
    const start = node.position.start.offset
    const end = node.position.end.offset
    if (text[start] !== '[') return
    const labelEnd = node.children.at(-1)?.position.end.offset ?? start + 1
    const label = text.slice(start + 1, labelEnd)
    const destination = text.slice(labelEnd, end)
    result += text.slice(offset, start) + render(label, destination, node.url.slice('file://'.length))
    offset = end
  }
  visit(fromMarkdown(text))
  return result + text.slice(offset)
}

export const messageFileText = (text) => mapFileLinks(text, (_label, _destination, path) => `<${path}>`)

export const displayFileLinks = (text, enabled = true) => mapFileLinks(text, (label, destination) => {
  if (!enabled) return label
  // Keep speech offsets aligned with the original message by padding inside the destination.
  const local = destination.replace(/^(\]\(\s*)(<?)file:\/\//i, '$1       $2')
  return `[${label}${local}`
})
