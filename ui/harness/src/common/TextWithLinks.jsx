import ReactMarkdown from 'react-markdown'

export const MarkdownLink = ({ href, title, children }) => {
  return <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a>
}

const InlineText = ({ children }) => {
  return <span>{children}</span>
}

// Keep the original text formatting while letting the Markdown parser find links.
const preserveText = () => (tree, file) => {
  const text = String(file)
  const links = []
  const collect = (node) => {
    if (node.type === 'link' && /^https?:\/\//i.test(node.url)) {
      links.push(node)
      return
    }
    if (['code', 'inlineCode', 'image', 'imageReference'].includes(node.type)) return
    node.children?.forEach(collect)
  }
  collect(tree)

  const children = []
  let offset = 0
  links.forEach((link) => {
    const start = link.position.start.offset
    const end = link.position.end.offset
    if (start > offset) children.push({ type: 'text', value: text.slice(offset, start) })
    children.push(link)
    offset = end
  })
  if (offset < text.length) children.push({ type: 'text', value: text.slice(offset) })
  tree.children = [{ type: 'paragraph', children }]
}

const components = { a: MarkdownLink, p: InlineText }

const TextWithLinks = ({ text }) => {
  return <ReactMarkdown remarkPlugins={[preserveText]} components={components}>{String(text ?? '')}</ReactMarkdown>
}

export default TextWithLinks
