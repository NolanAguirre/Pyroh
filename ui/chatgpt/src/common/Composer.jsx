import { Button, DevScope, TextArea } from 'component-library'

const Composer = ({ devId, draft, onDraft, onSend, disabled, sending, planEnabled, modelName, filesEnabled }) => {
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
          <Button devId="6rexqjb" type="submit" variant="primary" size="sm" disabled={disabled || !draft.trim()} loading={sending}>Send message</Button>
        </div>
      </form>
    </DevScope>
  )
}

export default Composer
