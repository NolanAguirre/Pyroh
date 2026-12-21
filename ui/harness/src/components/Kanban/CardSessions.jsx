import { createContext, useContext, useEffect, useState } from 'react'
import { Badge, Fold, FoldContent, FoldTrigger } from 'component-library'
import { urlWithSelection } from '../../appUrl'
import { STATUS_VARIANT } from '../../common/sessionStatus'
import { useWorkspaceApi } from '../../common/workspaceApi'

const CardSessionsContext = createContext(null)

const byCardId = sessions => {
  const cards = new Map()
  for (const session of sessions.sort((a, b) => b.createdAt - a.createdAt)) {
    if (!cards.has(session.cardId)) cards.set(session.cardId, [])
    cards.get(session.cardId).push(session)
  }
  return cards
}

export const CardSessionsProvider = ({ children, onOpenSession, paused }) => {
  const api = useWorkspaceApi()
  const [cards, setCards] = useState(() => new Map())
  const [unavailable, setUnavailable] = useState(false)

  // Share one refresh across the board and editor. Resume immediately after a launch.
  useEffect(() => {
    if (paused) return
    const controller = new AbortController()
    const { signal } = controller
    let timer
    const refresh = async () => {
      try {
        if (document.hidden) return
        const sessions = await api.listKanbanSessions({ signal })
        if (signal.aborted) return
        setCards(byCardId(sessions))
        setUnavailable(false)
      } catch {
        if (!signal.aborted) setUnavailable(true)
      } finally {
        if (!signal.aborted) timer = setTimeout(refresh, 4000)
      }
    }
    refresh()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [api, paused])

  return <CardSessionsContext.Provider value={{ cards, onOpenSession, unavailable }}>{children}</CardSessionsContext.Provider>
}

export const CardSessionsWarning = () => {
  const { unavailable } = useContext(CardSessionsContext)
  if (!unavailable) return null
  return <p className="kanban__error-banner" role="status">Could not refresh session links. Retrying…</p>
}

const SessionLink = ({ session, onOpenSession }) => {
  const { workspaceId, id, name, mode, status, createdAt, archived } = session
  const href = urlWithSelection(new URL(window.location.pathname, window.location.origin), workspaceId, id).href
  const label = mode ? `${mode[0].toUpperCase()}${mode.slice(1)} session` : 'Open session'
  const started = createdAt && new Date(createdAt).toLocaleString()
  const open = event => {
    if (!onOpenSession || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onOpenSession(workspaceId, id)
  }
  return <div className="kanban__session row">
    <a className="kanban__session-link" href={href} draggable={false} onClick={open} title={[name, started, id].filter(Boolean).join(' · ')}>
      {label} · {name || started || id}
    </a>
    {(archived || status) && <Badge size="small" variant={archived ? 'neutral' : STATUS_VARIANT[status] || 'neutral'}>{archived ? 'archived' : status.replaceAll('_', ' ')}</Badge>}
  </div>
}

const CardSessions = ({ card }) => {
  const { cards, onOpenSession } = useContext(CardSessionsContext)
  const sessions = cards.get(card.id)
  if (!sessions) return null
  const [latest, ...earlier] = sessions
  return <div className="kanban__sessions column">
    <SessionLink session={latest} onOpenSession={onOpenSession} />
    {earlier.length > 0 && <Fold>
      <FoldTrigger>{earlier.length} earlier {earlier.length === 1 ? 'session' : 'sessions'}</FoldTrigger>
      <FoldContent>{earlier.map(session => <SessionLink key={session.id} session={session} onOpenSession={onOpenSession} />)}</FoldContent>
    </Fold>}
  </div>
}

export default CardSessions
