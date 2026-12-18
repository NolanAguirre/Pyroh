import { useEffect, useRef, useState } from 'react'
import { Button, FormToggle } from 'component-library'
import { Icon, ICONS } from '../Session/icons'
import { createConversation } from './coordinator'
import './ConversationBar.css'

const ConversationBar = ({ activeId, enabled, setEnabled }) => {
  const current = useRef(null)
  const selected = useRef(activeId)
  selected.current = activeId
  const [{ status, message, warning, error }, setView] = useState({})

  const close = (reason = '') => {
    current.current?.stop()
    current.current = null
    setEnabled(false)
    setView({ error: reason })
  }

  useEffect(() => {
    const hide = () => close()
    window.addEventListener('pagehide', hide)
    return () => {
      window.removeEventListener('pagehide', hide)
      current.current?.stop()
      current.current = null
    }
  }, [])

  const toggle = () => {
    if (current.current) return close()
    const conversation = createConversation({
      selected: () => selected.current,
      update: patch => setView(previous => ({ ...previous, ...patch })),
      close: reason => {
        if (current.current === conversation) close(reason)
      },
    })
    current.current = conversation
    setView({ status: 'Starting…' })
    setEnabled(true)
    conversation.start().catch(err => {
      if (current.current === conversation) close(err.message || 'Could not start conversation.')
    })
  }

  return (
    <div className="conversation-bar row" role="region" aria-label="Conversation mode">
      <label className="conversation-bar__label row" htmlFor="conversation-mode">
        <Icon d={ICONS.mic} />
        Conversation
        <FormToggle field={{ name: 'conversation-mode', value: enabled, onChange: toggle }}
          aria-label="Conversation mode" title={enabled ? 'Stop listening and speaking' : 'Listen and speak across workspaces'} />
      </label>
      {enabled && <span className="conversation-bar__status" role="status">{status}</span>}
      {enabled && message && <span className="conversation-bar__message" title={message}>{message}</span>}
      {warning && <span className="conversation-bar__warning">{warning}</span>}
      {error && (
        <div className="conversation-bar__error row" role="alert">
          {error}
          <Button variant="ghost" size="sm" onClick={() => setView({})}>Dismiss</Button>
        </div>
      )}
    </div>
  )
}

export default ConversationBar
