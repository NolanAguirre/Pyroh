import { Button, DevScope, TextArea } from 'component-library'

const Composer = ({ devId, draft, onDraft, onSend, disabled, sending, planEnabled }) => {
  return (
    <DevScope id={devId} state={{ disabled, sending, planEnabled }}>
      <form className="composer column card-section" onSubmit={onSend}>
        <label htmlFor="chat-message" className="composer__label">Message</label>
        <DevScope id="cr6tudl">
          <TextArea id="chat-message" className="composer__input" value={draft} onChange={event => onDraft(event.target.value)} onSubmit={onSend} placeholder="Write a message…" rows={3} maxLength={100000} disabled={disabled || sending} />
        </DevScope>
        <div className="row composer__footer">
          <div className="column composer__details">
            <span>{planEnabled ? 'Using ChatGPT plan' : 'Connect your ChatGPT plan to send messages'}</span>
            <DevScope id="g0kk4su"><a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage</a></DevScope>
          </div>
          <Button devId="6rexqjb" type="submit" disabled={disabled || !draft.trim()} loading={sending}>Send</Button>
        </div>
      </form>
    </DevScope>
  )
}

export default Composer
