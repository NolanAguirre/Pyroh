import { BLOCKERS_QUERY, useKanbanApi } from './api'
import { Button } from 'component-library'
import { getCardLabel } from './cardLabels'
import KanbanQuery from './KanbanQuery'
import { routeUrl } from './navigation'

const blockerLabel = count => `${count} open blocker${count === 1 ? '' : 's'}`

export const BlockerBadge = ({ count }) => {
  if (!count) return null
  return <strong className="kanban__blocker-badge">{blockerLabel(count)}</strong>
}

export const blockerText = comment => {
  if (comment.blockerReason?.trim()) return comment.blockerReason
  if (!comment.blockerExecutionId) return comment.body
  const body = comment.body.replace(/^EPIC BLOCKED\s*/, '').trim()
  if (!body.startsWith('{')) return body || 'Review this ticket before continuing.'
  try {
    const { reason } = JSON.parse(body)
    if (typeof reason === 'string' && reason.trim()) return reason
  } catch { /* The original execution receipt may be incomplete. */ }
  return 'Review this ticket before continuing.'
}

export const ResolveBlocker = ({ comment, busy, onChange }) => {
  const { resolveBlocker } = useKanbanApi()
  return <Button type="button" variant="secondary" size="sm" disabled={busy}
    onClick={() => onChange(() => resolveBlocker(comment.id, !comment.blockerResolved))}>
    {comment.blockerResolved ? 'Reopen blocker' : 'Resolve blocker'}
  </Button>
}

const ChildLink = ({ child, busy, onOpenCard }) => {
  const boardId = child.boardColumnByColumnId.boardId
  const href = routeUrl(window.location.href, { boardId, taskId: child.id })
  return <a className="kanban__blocker-link" href={href} aria-disabled={busy} onClick={event => {
    if (busy) return event.preventDefault()
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onOpenCard(boardId, child)
  }}>{getCardLabel(child)}</a>
}

const BlockerList = ({ cardById, epic, busy, onChange, onOpenCard }) => {
  if (!cardById) return <p className="kanban__error" role="alert">This card is no longer available.</p>
  const cards = [cardById, ...cardById.cardsByParentId.nodes]
  const groups = cards.filter(card => card.cardCommentsByCardId.nodes.length)
  const count = groups.reduce((total, card) => total + card.cardCommentsByCardId.nodes.length, 0)
  if (!count) return <p className="kanban__blockers-empty" role="status">{epic ? 'No open blockers on this epic or its active tasks.' : 'No open blockers on this card.'}</p>
  return <section className="kanban__blockers card-section column" aria-label="Open blockers">
    <h3>Feedback needed · {blockerLabel(count)}</h3>
    <p>Reply to the comment on its card. Resolving a blocker closes the request without restarting any runs.</p>
    <div className="kanban__blocker-groups" role="region" aria-label="Blockers by card" tabIndex={0}>
      {groups.map(card => <div className="kanban__blocker-group" key={card.id}>
        {card.id === cardById.id ? <strong>{epic ? 'This epic' : 'This card'}</strong>
          : <ChildLink child={card} busy={busy} onOpenCard={onOpenCard} />}
        <ul className="kanban__blocker-list">
          {card.cardCommentsByCardId.nodes.map(comment => <li key={comment.id}>
            <p className="kanban__comment-body">{blockerText(comment)}</p>
            <ResolveBlocker comment={comment} busy={busy} onChange={onChange} />
          </li>)}
        </ul>
      </div>)}
    </div>
  </section>
}

const CardBlockers = ({ card, ...props }) => {
  return <KanbanQuery devId="kbblockers" query={BLOCKERS_QUERY} variables={{ cardId: card.id }}><BlockerList {...props} epic={card.epic} /></KanbanQuery>
}

export default CardBlockers
