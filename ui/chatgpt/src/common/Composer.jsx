import { Button, TextArea } from 'component-library'

const Composer = ({ draft, onDraft, onSend, disabled, sending, planEnabled }) => {
  return (
    <form className="composer column card-section" onSubmit={onSend}>
      <label htmlFor="chat-message" className="composer__label">Message</label>
      <TextArea id="chat-message" className="composer__input" value={draft} onChange={event => onDraft(event.target.value)} onSubmit={onSend} placeholder="Write a message…" rows={3} maxLength={100000} disabled={disabled || sending} />
      <div className="row composer__footer">
        <div className="column composer__details">
          <span>{planEnabled ? 'Using ChatGPT plan' : 'Connect your ChatGPT plan to send messages'}</span>
          <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage</a>
        </div>
        <Button type="submit" disabled={disabled || !draft.trim()} loading={sending}>Send</Button>
      </div>
    </form>
  )
}

export default Composer
