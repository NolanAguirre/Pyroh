import { useEffect, useRef } from 'react'
import { DevScope } from 'component-library'
import ToolActivity from './ToolActivity.jsx'

const Transcript = ({ devId, messages, busy }) => {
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
    <DevScope id={devId} state={{ busy }}>
      <div className="transcript column" onScroll={trackScroll} role="log" aria-label="Chat transcript" aria-busy={busy}>
        {messages.length === 0 && (
          <div className="transcript__empty column">
            <h2>Your chats, saved here.</h2>
            <p>Start a conversation using your ChatGPT plan. Return to it anytime or export its transcript.</p>
          </div>
        )}
        {messages.map(message => (
          <DevScope id="x0k9agm" key={message.id} state={{ messageId: message.id, role: message.role, status: message.status }}>
            <article className={`message message--${message.role} column`}>
              <div className="row message__header">
                <strong>{message.role === 'user' ? 'You' : 'Assistant'}</strong>
                <span>{message.status === 'streaming' || message.status === 'pending' ? 'Writing…' : message.status !== 'completed' ? message.status : ''}</span>
              </div>
              <ToolActivity devId="9leqilq" activity={message.tool_activity} />
              <div className="message__content">{message.content || (busy ? 'Waiting for a reply…' : message.tool_activity?.length ? 'File activity is shown above.' : 'No text was returned.')}</div>
              {message.error && <p className="message__error">{message.error}</p>}
            </article>
          </DevScope>
        ))}
        <div ref={end} />
      </div>
    </DevScope>
  )
}

export default Transcript
