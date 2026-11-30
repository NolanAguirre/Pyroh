import { useEffect, useRef } from 'react'
import { AIOutput, Badge, DevScope } from 'component-library'
import ChatFileLinks from '../components/ChatFileLinks.jsx'
import ToolActivity from './ToolActivity.jsx'
import AttachmentList from './AttachmentList.jsx'
import { messageSpeechId } from './useSpeech.js'

const SUGGESTIONS = [
  {
    id: 'summarize',
    title: 'Summarize notes',
    description: 'Read uploaded files in your workspace and summarize key takeaways.',
    prompt: 'List the files in my workspace and summarize the key points.',
  },
  {
    id: 'draft',
    title: 'Draft a specification',
    description: 'Outline architecture, schema design, and implementation steps.',
    prompt: 'Help me draft a clean technical specification and implementation plan.',
  },
  {
    id: 'debug',
    title: 'Review and debug',
    description: 'Walk through an error log, query, or tricky edge case step by step.',
    prompt: 'Help me diagnose a bug and propose a minimal, reliable fix.',
  },
]

const statusLabels = {
  pending: 'Queued…',
  streaming: 'Running…',
  failed: 'Failed',
  interrupted: 'Interrupted',
}

const statusTones = {
  pending: 'info',
  streaming: 'info',
  failed: 'danger',
  interrupted: 'warning',
}

const Transcript = ({ devId, messages, busy, modelName, filesEnabled, onSuggestion, accountId, workspaceId, conversationId, speechRef }) => {
  const end = useRef(null)
  const follow = useRef(true)

  useEffect(() => {
    if (follow.current) end.current?.scrollIntoView({ block: 'nearest' })
  }, [messages])

  const trackScroll = event => {
    const element = event.currentTarget
    follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 100
  }

  return (
    <ChatFileLinks key={`${accountId}:${workspaceId || '_default'}:${conversationId || ''}`} accountId={accountId} workspaceId={workspaceId} conversationId={conversationId}>
    <DevScope id={devId} state={{ busy, count: messages.length }}>
      <div ref={speechRef} className="transcript column" onScroll={trackScroll} role="log" aria-label="Chat transcript" aria-busy={busy}>
        <div className="transcript__inner column">
          {messages.length === 0 && (
            <div className="transcript__empty column">
              <div className="transcript__hero column">
                <span className="transcript__eyebrow">Direct plan session</span>
                <h2>What would you like to work on?</h2>
                <p>Conversations are stored locally in PostgreSQL and powered by your connected ChatGPT plan.</p>
                <div className="row transcript__pills">
                  {modelName && <Badge variant="neutral" size="small">{modelName}</Badge>}
                  <Badge variant={filesEnabled ? 'success' : 'neutral'} size="small">{filesEnabled ? 'Workspace files enabled' : 'Workspace files off'}</Badge>
                </div>
              </div>
              {onSuggestion && (
                <div className="transcript__suggestions">
                  {SUGGESTIONS.map(item => (
                    <DevScope id="xmg835k" key={item.id} state={{ suggestionId: item.id }}>
                      <button type="button" className="transcript__suggestion column card-section" onClick={() => onSuggestion(item.prompt)}>
                        <strong className="transcript__suggestion-title">{item.title}</strong>
                        <span className="transcript__suggestion-desc">{item.description}</span>
                      </button>
                    </DevScope>
                  ))}
                </div>
              )}
            </div>
          )}
          {messages.map(message => {
            const isUser = message.role === 'user'
            const showStatus = message.status && message.status !== 'completed'
            return (
              <DevScope id="x0k9agm" key={message.id} state={{ messageId: message.id, role: message.role, status: message.status }}>
                <article className={`message message--${message.role} column`}>
                  <header className="row message__header">
                    <div className="row message__author">
                      <span className={`message__avatar message__avatar--${message.role}`} aria-hidden="true">{isUser ? 'U' : 'AI'}</span>
                      <strong>{isUser ? 'You' : 'ChatGPT'}</strong>
                    </div>
                    {showStatus && (
                      <Badge variant={statusTones[message.status] || 'neutral'} size="small">
                        {statusLabels[message.status] || message.status}
                      </Badge>
                    )}
                  </header>
                  <AttachmentList attachments={message.attachments} accountId={accountId} conversationId={conversationId} />
                  <ToolActivity devId="9leqilq" activity={message.tool_activity} />
                  <div className="message__content" data-speech-source-id={isUser && message.content ? messageSpeechId(conversationId, message.id) : undefined}>
                    {message.content
                      ? isUser ? message.content : <AIOutput text={message.content} sourceId={messageSpeechId(conversationId, message.id)} />
                      : (isUser && message.attachments?.length ? 'Attached files' : message.status === 'pending' ? 'Queued. Waiting to start…' : message.status === 'streaming' ? 'Working on your reply…' : message.tool_activity?.length ? 'File activity is shown above.' : 'No text was returned.')}
                  </div>
                  {message.error && <p className="message__error">{message.error}</p>}
                </article>
              </DevScope>
            )
          })}
          <div ref={end} />
        </div>
      </div>
    </DevScope>
    </ChatFileLinks>
  )
}

export default Transcript
