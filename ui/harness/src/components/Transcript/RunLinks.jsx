import { decodeRunReference, runReferencePattern } from 'prompt-triggers'
import { runHref } from '../../appUrl'
import { useWorkspaceId } from '../../common/workspaceApi'

const RunLink = ({ workspaceId, reference, compact }) => {
  const run = decodeRunReference(reference)
  const name = run.kind === 'vision' ? 'Vision mode' : 'Council'
  const label = compact ? `${name} ${run.id.slice(0, 8)}` : reference
  return <a className="transcript__run-link" href={runHref(workspaceId, run)} title={`Open ${name} run ${reference}`} target="_blank" rel="noopener noreferrer">{label}</a>
}

// Keep prompt text and speech offsets intact, including any appended paths.
export const RunLinks = ({ text }) => {
  const workspaceId = useWorkspaceId()
  if (!workspaceId || typeof text !== 'string') return text
  const parts = []
  let offset = 0
  for (const match of text.matchAll(runReferencePattern)) {
    parts.push(text.slice(offset, match.index))
    parts.push(<RunLink key={match.index} workspaceId={workspaceId} reference={match[0]} />)
    offset = match.index + match[0].length
  }
  if (!offset) return text
  parts.push(text.slice(offset))
  return parts
}

// Show links alongside the reply's files without changing Markdown or code samples.
export const ReplyRunLinks = ({ text, workspaceId }) => {
  if (!workspaceId || typeof text !== 'string') return null
  const references = [...new Set(text.match(runReferencePattern))]
  if (!references.length) return null
  return (
    <div className="transcript__run-links row" role="group" aria-label="Runs in this message">
      {references.map(reference => <RunLink key={reference} workspaceId={workspaceId} reference={reference} compact />)}
    </div>
  )
}
