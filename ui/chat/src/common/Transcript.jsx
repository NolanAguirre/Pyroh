import { useEffect, useRef, useState } from 'react'
import { AIOutput, Badge, Button, DevScope } from 'component-library'
import ChatFileLinks from '../components/ChatFileLinks.jsx'
import GeneratedImages from '../components/GeneratedImages.jsx'
import ToolActivity from './ToolActivity.jsx'
import AttachmentList from './AttachmentList.jsx'
import { messageSpeechId } from './useSpeech.js'
import { messageReference } from '../../../../services/chat/lib/references.js'
import ReferenceCopy from './ReferenceCopy.jsx'
import copyText from './copyText.js'
import useSpeechSelection from './useSpeechSelection.js'

const SUGGESTIONS = [
  {
    id: 'summarize',
    requiresFiles: true,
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

const CopyIcon = () => {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  )
}

const CheckIcon = () => {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

const MessageCopy = ({ text, label = 'Copy message' }) => {
  const [status, setStatus] = useState('')
  const copied = status === 'Copied'

  useEffect(() => {
    if (!status) return undefined
    const timeout = setTimeout(() => setStatus(''), 2000)
    return () => clearTimeout(timeout)
  }, [status])

  const copy = async () => {
    try {
      await copyText(text)
      setStatus('Copied')
    } catch {
      setStatus('Copy failed')
    }
  }

  return (
    <>
      {status && !copied && <span className="message__copy-error" role="status" data-speech-ignore>{status}</span>}
      <button
        type="button"
        className="message__copy"
        aria-label={copied ? 'Copied' : label}
        title={status || 'Copy'}
        onClick={copy}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </button>
    </>
  )
}

const SvgPreview = ({ source, fallback }) => {
  const [failedSource, setFailedSource] = useState(null)

  if (failedSource === source) return fallback

  return (
    <div className="ai-output__code">
      <div className="ai-output__code-bar" data-speech-ignore>
        <span className="ai-output__code-lang">svg</span>
        <MessageCopy text={source} label="Copy SVG source" />
      </div>
      <img
        className="message__svg-preview"
        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`}
        alt="SVG preview"
        onError={() => setFailedSource(source)}
      />
    </div>
  )
}

const Transcript = ({ devId, messages, busy, modelName, filesEnabled, onSuggestion, accountId, workspaceId, conversationId, speechRef, speech }) => {
  const end = useRef(null)
  const follow = useRef(true)
  const selection = useSpeechSelection({ speechRef, messages, conversationId, accountId, workspaceId })

  useEffect(() => {
    if (follow.current && !speech.readingTranscript) end.current?.scrollIntoView({ block: 'nearest' })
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
                <span className="transcript__eyebrow">New chat</span>
                <h2>What would you like to work on?</h2>
                <p>Conversations are stored locally in PostgreSQL.</p>
                <div className="row transcript__pills">
                  {modelName && <Badge variant="neutral" size="small">{modelName}</Badge>}
                  <Badge variant={filesEnabled ? 'success' : 'neutral'} size="small">{filesEnabled ? 'Workspace files enabled' : 'Workspace files off'}</Badge>
                </div>
              </div>
              {onSuggestion && (
                <div className="transcript__suggestions">
                  {SUGGESTIONS.filter(item => filesEnabled || !item.requiresFiles).map(item => (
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
                      <strong>{isUser ? 'You' : 'Assistant'}</strong>
                    </div>
                    {(showStatus || message.content) && (
                      <div className="row message__tools">
                        {showStatus && (
                          <Badge variant={statusTones[message.status] || 'neutral'} size="small">
                            {statusLabels[message.status] || message.status}
                          </Badge>
                        )}
                        {message.content && <MessageCopy text={message.content} />}
                      </div>
                    )}
                  </header>
                  <ReferenceCopy reference={message.reference_id || messageReference(message.id)} label="message" />
                  <AttachmentList attachments={message.attachments} accountId={accountId} conversationId={conversationId} />
                  <ToolActivity devId="9leqilq" activity={message.tool_activity} />
                  {!isUser && <GeneratedImages attachments={message.attachments} accountId={accountId} conversationId={conversationId} />}
                  <div className="message__content" data-speech-source-id={isUser && message.content ? messageSpeechId(conversationId, message.id) : undefined}>
                    {message.content
                      ? isUser ? message.content : <AIOutput
                        text={message.content}
                        sourceId={messageSpeechId(conversationId, message.id)}
                        renderCode={({ language, closed, start, end, fallback }) => {
                          if (language.toLowerCase() !== 'svg' || !closed) return fallback
                          return <SvgPreview source={message.content.slice(start, end)} fallback={fallback} />
                        }}
                      />
                      : (isUser && message.attachments?.length ? 'Attached files' : message.status === 'pending' ? 'Queued. Waiting to start…' : message.status === 'streaming' ? 'Working on your reply…' : message.attachments?.some(file => file.kind === 'image') ? null : message.tool_activity?.length ? 'Tool activity is shown above.' : 'No text was returned.')}
                  </div>
                  {message.error && <p className="message__error">{message.error}</p>}
                </article>
              </DevScope>
            )
          })}
          <div ref={end} />
        </div>
        {selection.target && (
          <div ref={selection.toolbarRef} className="transcript__speech-selection row card-section" data-speech-scroll-inset="" role="group" aria-label="Read selected text">
            <span className="transcript__speech-preview" title={selection.target.preview}>{selection.target.preview}</span>
            <Button type="button" variant="secondary" size="sm" onPointerDown={event => event.preventDefault()} onClick={() => {
              speech.readFrom(selection.target)
              selection.clear()
            }}>Read from here</Button>
            <Button type="button" variant="ghost" size="sm" onPointerDown={event => event.preventDefault()} onClick={selection.clear}>Dismiss</Button>
          </div>
        )}
      </div>
    </DevScope>
    </ChatFileLinks>
  )
}

export default Transcript
