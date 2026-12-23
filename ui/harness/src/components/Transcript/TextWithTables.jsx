import { AIOutput } from 'component-library'
import { displayFileLinks } from './fileLinks'
import MermaidDiagram from './MermaidDiagram'

const renderCode = ({ language, text, closed, fallback }) => {
  if (closed && language.toLowerCase() === 'mermaid') return <MermaidDiagram code={text} fallback={fallback} />
  return fallback
}

const TextWithTables = ({ text, sourceId, fileLinks }) => {
  return <AIOutput text={displayFileLinks(text, fileLinks)} sourceId={sourceId} classPrefix="transcript" renderCode={renderCode} />
}

export default TextWithTables
