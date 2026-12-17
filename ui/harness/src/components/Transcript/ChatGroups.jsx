import { useRef } from 'react'
import { Button } from 'component-library'
import { formatNumber } from '../../format'
import { sessionLink } from '../RunAnalytics/sessionLink'

const chatLabel = (boundary, index) => {
  if (!boundary) return 'Chat 1 · Original'
  const reason = boundary.reason === 'automatic' ? 'Automatic' : 'Manual'
  const time = boundary.ts ? new Date(boundary.ts).toLocaleString() : ''
  return [`Chat ${index + 1}`, `${reason} compaction`, time].filter(Boolean).join(' · ')
}

const Handoff = ({ boundary, workspaceId }) => {
  const { summary, summarySessionId, summaryRunId, usedTokens, maxTokens, provider, model } = boundary
  const usage = usedTokens != null && maxTokens > 0
    ? `${formatNumber(usedTokens)} / ${formatNumber(maxTokens)} tokens (${Math.round(100 * usedTokens / maxTokens)}%)` : ''
  return (
    <>
      <div className="transcript-chat__info row">
        {usage && <span>{usage}</span>}
        {provider && <span>Continued with {[provider, model].filter(Boolean).join(' · ')}</span>}
        {summarySessionId && (
          <a className="transcript__run-link" href={sessionLink(workspaceId, summarySessionId, summaryRunId)}>
            Open summarizer session
          </a>
        )}
      </div>
      {summary && (
        <details className="transcript-chat__handoff">
          <summary>Handoff summary</summary>
          <div className="transcript__text">{summary}</div>
        </details>
      )}
    </>
  )
}

const ChatGroups = ({ chats, workspaceId, renderPart }) => {
  const sections = useRef([])
  const jump = index => {
    const section = sections.current[index]
    section?.focus({ preventScroll: true })
    section?.scrollIntoView({ block: 'start' })
  }
  const grouped = chats.length > 1
  if (!grouped && !chats[0].boundary) return chats[0].parts.map(renderPart)
  return (
    <>
      {grouped && (
        <nav className="transcript-chats row" aria-label="Chats in this session">
          <select className="transcript-chats__select" aria-label="Jump to chat" value="" onChange={event => jump(Number(event.target.value))}>
            <option value="" disabled>Jump to chat ({chats.length})</option>
            {chats.map(({ boundary }, index) => (
              <option key={boundary?.id || 'original'} value={index}>{chatLabel(boundary, index)}</option>
            ))}
          </select>
          <Button type="button" size="sm" variant="ghost" onClick={() => jump(chats.length - 1)}>Latest chat</Button>
        </nav>
      )}
      {chats.map(({ boundary, parts }, index) => (
        <section
          key={boundary?.id || 'original'}
          ref={node => { sections.current[index] = node }}
          className="transcript-chat column"
          aria-label={`Chat ${index + 1}`}
          tabIndex={-1}
        >
          <header className="transcript-chat__header column">
            <h3 className="transcript-chat__title">{chatLabel(boundary, index)}</h3>
            {boundary && <Handoff boundary={boundary} workspaceId={workspaceId} />}
          </header>
          {parts.map(renderPart)}
        </section>
      ))}
    </>
  )
}

export default ChatGroups
