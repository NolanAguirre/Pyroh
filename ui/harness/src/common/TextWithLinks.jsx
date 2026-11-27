import { createContext, useCallback, useContext, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { speechSourcePositions } from 'component-library'
import api from '../api'

const FileLinkContext = createContext(null)

const isFileLink = (href) => Boolean(href)
  && !/^(?:[a-z][a-z\d+.-]*:|\/\/|#|\?)/i.test(href)

export const FileLinkProvider = ({ workspaceId, onOpenFile, children }) => {
  const openFile = useCallback(async (href) => {
    const path = href.includes('/') ? href : `./${href}`
    const { files } = await api.fsMessageFiles(workspaceId, `<${path}>`)
    if (!files.length) throw new Error('File not found in this workspace')
    onOpenFile(files[0].path)
  }, [workspaceId, onOpenFile])

  return <FileLinkContext.Provider value={workspaceId && onOpenFile ? openFile : null}>{children}</FileLinkContext.Provider>
}

export const MarkdownLink = ({ href, title, children }) => {
  const openFile = useContext(FileLinkContext)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')

  if (openFile && isFileLink(href)) {
    const open = async (event) => {
      event.preventDefault()
      if (opening) return
      setOpening(true)
      setError('')
      try {
        await openFile(href)
      } catch (err) {
        setError(err.message || 'Unable to open file')
      } finally {
        setOpening(false)
      }
    }

    return (
      <>
        <a href={href} title={title || `Open in Code Explorer: ${href}`} onClick={open} aria-busy={opening}>{children}</a>
        {error && <span role="alert" title={error}> ({href})</span>}
      </>
    )
  }

  return <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a>
}

const InlineText = ({ children }) => {
  return <span>{children}</span>
}

// Keep the original text formatting while letting the Markdown parser find links.
const preserveText = ({ fileLinks = false } = {}) => (tree, file) => {
  const text = String(file)
  const links = []
  const collect = (node) => {
    if (node.type === 'link' && (/^https?:\/\//i.test(node.url) || (fileLinks && isFileLink(node.url)))) {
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
    if (start > offset) children.push({ type: 'text', value: text.slice(offset, start), position: { start: { offset }, end: { offset: start } } })
    children.push(link)
    offset = end
  })
  if (offset < text.length) children.push({ type: 'text', value: text.slice(offset), position: { start: { offset }, end: { offset: text.length } } })
  tree.children = [{ type: 'paragraph', children }]
}

const components = { a: MarkdownLink, p: InlineText }

const TextWithLinks = ({ text }) => {
  const openFile = useContext(FileLinkContext)

  return <ReactMarkdown remarkPlugins={[[preserveText, { fileLinks: Boolean(openFile) }]]} rehypePlugins={[speechSourcePositions]} components={components}>{String(text ?? '')}</ReactMarkdown>
}

export default TextWithLinks
