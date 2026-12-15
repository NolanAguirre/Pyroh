import { useState } from 'react'
import { AIOutput, Badge } from 'component-library'
import ToolActivity from '../common/ToolActivity.jsx'
import ChatFileLinks from './ChatFileLinks.jsx'
import './ChatSubagents.css'

const tones = { running: 'info', completed: 'success', failed: 'danger', interrupted: 'warning' }

const formatUsage = usage => {
  if (!usage) return ''

  const counts = [
    ['input', usage.input ?? usage.input_tokens ?? usage.inputTokens],
    ['output', usage.output ?? usage.output_tokens ?? usage.outputTokens],
    ['cached', usage.cacheRead ?? usage.cached_input_tokens ?? usage.cache_read_input_tokens],
    ['cache write', usage.cacheWrite ?? usage.cache_creation_input_tokens],
    ['reasoning', usage.reasoning ?? usage.reasoning_tokens],
    ['total', usage.total ?? usage.total_tokens ?? usage.totalTokens]
  ]
  return counts.filter(([, count]) => Number.isFinite(count))
    .map(([label, count]) => `${count.toLocaleString()} ${label}`)
    .join(' · ')
}

const SubagentRow = ({ agent }) => {
  const [expanded, setExpanded] = useState(false)
  const usage = formatUsage(agent.usage)

  return (
    <li className="chat-subagents__item card-section">
      <button
        type="button"
        className="chat-subagents__toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(current => !current)}
      >
        <Badge variant={tones[agent.status] || 'neutral'} size="small">{agent.status}</Badge>
        <span className="chat-subagents__task">{agent.task || 'Untitled task'}</span>
      </button>
      {expanded && (
        <div className="chat-subagents__transcript column">
          <p className="chatgpt__hint">{[agent.mode, agent.provider, agent.model, agent.id].filter(Boolean).join(' · ')}</p>
          <ToolActivity devId="r4d8m2b" activity={agent.tool_activity ?? []} />
          {agent.content ? (
            <div className="message__content"><AIOutput text={agent.content} /></div>
          ) : !agent.error && (
            <p className="chatgpt__hint">{agent.status === 'running' ? 'Waiting for a reply…' : 'No text was returned.'}</p>
          )}
          {agent.truncated && <p className="chatgpt__hint">This transcript was truncated.</p>}
          {agent.error && <p className="message__error">{agent.error}</p>}
          {usage && <p className="chatgpt__hint">Tokens · {usage}</p>}
        </div>
      )}
    </li>
  )
}

const ChatSubagents = ({ subagents, accountId, workspaceId, conversationId }) => {
  return (
    <ChatFileLinks accountId={accountId} workspaceId={workspaceId} conversationId={conversationId}>
      <section className="transcript column" role="tabpanel" aria-label="Subagents" tabIndex={0}>
        {subagents.length ? (
          <ul className="transcript__inner chat-subagents column">
            {subagents.map(agent => <SubagentRow key={agent.id} agent={agent} />)}
          </ul>
        ) : <p className="chatgpt__hint">No subagents in this chat.</p>}
      </section>
    </ChatFileLinks>
  )
}

export default ChatSubagents
