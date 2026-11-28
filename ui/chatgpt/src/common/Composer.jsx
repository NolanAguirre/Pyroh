import { useEffect } from 'react'
import { Button, DevScope, TextArea } from 'component-library'

const PlayIcon = () => {
  return <svg className="composer__action-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4 2.5v11l10-5.5z" /></svg>
}

const PauseIcon = () => {
  return <svg className="composer__action-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z" /></svg>
}

const StopIcon = () => {
  return <svg className="composer__action-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3.5 3.5h9v9h-9z" /></svg>
}

const Composer = ({
  devId,
  draft,
  onDraft,
  onSend,
  dictation,
  speech,
  disabled,
  sending,
  planEnabled,
  modelName,
  filesEnabled,
}) => {
  useEffect(() => {
    if (disabled || sending) dictation.discard()
  }, [disabled, sending, dictation.discard])

  const speechLabel = speech.active ? speech.paused ? 'Resume reading' : 'Pause reading' : 'Read last message'

  return (
    <DevScope id={devId} state={{ disabled, sending, planEnabled }}>
      <form className="composer column card-section" onSubmit={onSend}>
        <div className="row composer__top">
          <label htmlFor="chat-message" className="composer__label">Message</label>
          <span className="composer__shortcut">Enter to send · Shift+Enter for newline</span>
        </div>
        <DevScope id="cr6tudl">
          <TextArea id="chat-message" className="composer__input" value={draft} onChange={event => onDraft(event.target.value)} onSubmit={onSend} placeholder={planEnabled ? 'Ask anything or reference workspace files…' : 'Connect your ChatGPT account to start chatting…'} rows={3} maxLength={100000} disabled={disabled || sending} />
        </DevScope>
        <div className="row composer__footer">
          <div className="row composer__details">
            <span className={`composer__status-dot${planEnabled ? ' composer__status-dot--ready' : ''}`} aria-hidden="true" />
            <span>{planEnabled ? `Connected${modelName ? ` · ${modelName}` : ''}${filesEnabled ? ' · Files on' : ''}` : 'Connect your ChatGPT plan to send messages'}</span>
            <span className="composer__sep" aria-hidden="true">·</span>
            <DevScope id="g0kk4su"><a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage</a></DevScope>
          </div>
          <div className="row composer__actions">
            {speech.active ? (
              <span className="composer__icon-btn">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={speech.paused ? speech.resume : speech.pause}
                  disabled={speech.disabled}
                  aria-label={speechLabel}
                  title={speechLabel}
                  aria-describedby="chat-speech-status chat-speech-error"
                >
                  {speech.paused ? <PlayIcon /> : <PauseIcon />}
                </Button>
              </span>
            ) : (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={speech.toggle}
                disabled={speech.disabled}
                aria-label={speechLabel}
                title={speechLabel}
                aria-describedby="chat-speech-status chat-speech-error"
              >
                Read
              </Button>
            )}
            {speech.active && (
              <span className="composer__icon-btn">
                <Button type="button" variant="danger" size="sm" onClick={speech.stop} aria-label="Stop reading and discard playback" title="Stop reading">
                  <StopIcon />
                </Button>
              </span>
            )}
            <span className="composer__icon-btn">
              <Button
                type="button"
                variant={dictation.recording ? 'danger' : 'secondary'}
                size="sm"
                onClick={dictation.toggle}
                onPointerEnter={dictation.prepareMicrophone}
                onFocus={dictation.prepareMicrophone}
                onPointerDown={dictation.prepareMicrophone}
                disabled={disabled || sending || dictation.pending || !dictation.supported}
                aria-label={dictation.pending ? dictation.status : dictation.recording ? 'Stop and transcribe' : 'Start dictation'}
                aria-pressed={dictation.recording}
                aria-busy={dictation.pending}
                aria-describedby="chat-dictation-status"
                title={dictation.error || dictation.status || 'Start dictation'}
              >
                <svg className={`composer__mic${dictation.recording ? ' composer__mic--recording' : ''}`} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6 2.5h4v6.5h-4zM3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2M5.5 14h5" />
                </svg>
              </Button>
            </span>
            {(dictation.recording || dictation.pending) && <Button type="button" variant="ghost" size="sm" onClick={dictation.discard}>Cancel dictation</Button>}
            <Button devId="6rexqjb" type="submit" variant="primary" size="sm" disabled={disabled || sending || (!draft.trim() && !dictation.recording && !dictation.pending)} loading={sending}>Send message</Button>
          </div>
        </div>
        <p id="chat-dictation-status" className="composer__dictation-status" role="status">{dictation.status}</p>
        <p id="chat-speech-status" className="composer__speech-status" role="status">{speech.status}</p>
        <p id="chat-speech-error" className="composer__speech-error" role="alert">{speech.error}</p>
        {dictation.error && <p className="composer__dictation-error" role="alert">{dictation.error}</p>}
      </form>
    </DevScope>
  )
}

export default Composer
