import { AIOutput } from 'component-library'
import MermaidDiagram from './MermaidDiagram'

const renderCode = ({ language, text, closed, fallback }) => {
  if (closed && language.toLowerCase() === 'mermaid') return <MermaidDiagram code={text} fallback={fallback} />
  return fallback
}

const TextWithTables = ({ text, sourceId }) => {
  return <AIOutput text={text} sourceId={sourceId} classPrefix="transcript" renderCode={renderCode} />
}

export default TextWithTables
