import { useState } from 'react'
import { Button } from 'component-library'

const RenameConversation = ({ conversation, disabled, onRename }) => {
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState('')

  const save = async event => {
    event.preventDefault()
    if (disabled || !title.trim()) return
    if (await onRename(conversation, title)) setEditing(false)
  }

  const startEditing = () => {
    setTitle(conversation.title || '')
    setEditing(true)
  }

  if (!editing) {
    return <Button type="button" variant="ghost" size="sm" disabled={disabled} aria-label={`Rename ${conversation.title || 'New chat'}`} onClick={startEditing}>Rename</Button>
  }

  return (
    <form className="chat-rename row" onSubmit={save} onKeyDown={event => {
      if (event.key === 'Escape' && !disabled) {
        event.preventDefault()
        setEditing(false)
      }
    }}>
      <input className="chatgpt__search-input chat-rename__input" aria-label="Chat title" value={title} onChange={event => setTitle(event.target.value)} disabled={disabled} autoFocus required />
      <Button type="submit" variant="secondary" size="sm" disabled={disabled || !title.trim()}>Save</Button>
      <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => setEditing(false)}>Cancel</Button>
    </form>
  )
}

export default RenameConversation
