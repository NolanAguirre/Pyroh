import { useState } from 'react'
import { Button, FormTextarea } from 'component-library'
import { BLOCKERS_QUERY, useKanbanApi } from './api'
import { getCardLabel } from './cardLabels'
import KanbanQuery from './KanbanQuery'
import { routeUrl } from './navigation'

const blockerLabel = count => `${count} open blocker${count === 1 ? '' : 's'}`

export const BlockerBadge = ({ count, card, busy, onReview }) => {
  if (!count) return null
  if (onReview) return <button type="button" className="kanban__blocker-badge" disabled={busy} aria-haspopup="dialog"
    aria-label={`Review ${blockerLabel(count)} on ${getCardLabel(card)}`} onClick={() => onReview(card)}>{blockerLabel(count)}</button>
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

const BlockerReview = ({ groups, startId, user, busy, onChange, onDone }) => {
  const { reviewBlocker } = useKanbanApi()
  const [selectedId, setSelectedId] = useState(startId)
  const [drafts, setDrafts] = useState({})
  const [reviewed, setReviewed] = useState([])
  const [notice, setNotice] = useState('')
  const remaining = groups.flatMap(card => card.cardCommentsByCardId.nodes
    .filter(comment => !reviewed.includes(comment.id))
    .map(comment => ({ card, comment })))
  const index = Math.max(0, remaining.findIndex(item => item.comment.id === selectedId))
  if (!remaining.length) {
    const kept = groups.reduce((count, card) => count + card.cardCommentsByCardId.nodes.length, 0)
    return <div className="kanban__review column">
      <p role="status">{reviewed.length ? 'Review complete. ' : ''}{kept ? `${blockerLabel(kept)} remaining.` : 'No open blockers.'}</p>
      <div><Button type="button" onClick={onDone} disabled={busy}>Done</Button></div>
    </div>
  }
  const { card, comment } = remaining[index]
  const feedback = drafts[comment.id] || ''
  const reason = blockerText(comment)
  const move = offset => {
    setSelectedId(remaining[index + offset].comment.id)
    setNotice('')
  }
  const respond = async action => {
    if (busy || (action === 'keep' && !feedback.trim())) return
    setNotice('')
    const saved = await onChange(() => reviewBlocker(comment, action, reason, feedback.trim(), user.id))
    if (!saved) return
    setReviewed(current => [...current, comment.id])
    setSelectedId(remaining[index + 1]?.comment.id || remaining[0].comment.id)
    setNotice(action === 'keep' ? 'Comment saved. Blocker kept open.' : action === 'resolve' ? 'Blocker resolved.' : 'Blocker flag removed.')
  }
  return <section className="kanban__review column" aria-label="Review blockers" aria-busy={busy}>
    <div className="kanban__review-nav row">
      <strong aria-live="polite">Blocker {index + 1} of {remaining.length} to review</strong>
      <Button type="button" size="sm" variant="secondary" disabled={busy || !index} onClick={() => move(-1)}>Previous</Button>
      <Button type="button" size="sm" variant="secondary" disabled={busy || index === remaining.length - 1} onClick={() => move(1)}>Next</Button>
    </div>
    {notice && <p className="kanban__review-status" role="status">{notice}</p>}
    <div className="kanban__blockers card-section column" key={comment.id}>
      <h3>{getCardLabel(card)}</h3>
      <p className="kanban__comment-body" tabIndex={0}>{reason}</p>
    </div>
    <label>Feedback
      <FormTextarea rows={4} disabled={busy} maxLength={18000} placeholder="What should the next run know?"
        field={{ value: feedback, onChange: event => setDrafts({ ...drafts, [comment.id]: event.target.value }) }} />
    </label>
    <p className="kanban__review-hint">Your decision and feedback go in one comment on this card for the next Run Epic. Add feedback to keep a blocker open.</p>
    <div className="kanban__review-actions row">
      <Button type="button" disabled={busy} onClick={() => respond('resolve')}>Resolve blocker</Button>
      <Button type="button" variant="secondary" disabled={busy} onClick={() => respond('unmark')}>Not a blocker</Button>
      <Button type="button" variant="secondary" disabled={busy || !feedback.trim()} onClick={() => respond('keep')}>Comment and keep open</Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={onDone}>Close review</Button>
    </div>
  </section>
}

const BlockerList = ({ cardById, epic, user, busy, onChange, onOpenCard, onDone }) => {
  const [startId, setStartId] = useState(null)
  if (!cardById) return <p className="kanban__error" role="alert">This card is no longer available.</p>
  const cards = [cardById, ...cardById.cardsByParentId.nodes]
  const groups = cards.filter(card => card.cardCommentsByCardId.nodes.length)
  if (onDone || startId) return <BlockerReview groups={groups} startId={startId} user={user} busy={busy} onChange={onChange} onDone={onDone || (() => setStartId(null))} />
  const count = groups.reduce((total, card) => total + card.cardCommentsByCardId.nodes.length, 0)
  if (!count) return <p className="kanban__blockers-empty" role="status">{epic ? 'No open blockers on this epic or its active tasks.' : 'No open blockers on this card.'}</p>
  return <section className="kanban__blockers card-section column" aria-label="Open blockers">
    <h3>Feedback needed · {blockerLabel(count)}</h3>
    <p>Review a blocker to leave feedback for the next run. Saving feedback does not restart a run.</p>
    <div className="kanban__blocker-groups" role="region" aria-label="Blockers by card" tabIndex={0}>
      {groups.map(card => <div className="kanban__blocker-group" key={card.id}>
        {card.id === cardById.id ? <strong>{epic ? 'This epic' : 'This card'}</strong>
          : <ChildLink child={card} busy={busy} onOpenCard={onOpenCard} />}
        <ul className="kanban__blocker-list">
          {card.cardCommentsByCardId.nodes.map(comment => <li key={comment.id}>
            <p className="kanban__comment-body">{blockerText(comment)}</p>
            <Button type="button" size="sm" disabled={busy} onClick={() => setStartId(comment.id)}>Review</Button>
            <ResolveBlocker comment={comment} busy={busy} onChange={onChange} />
          </li>)}
        </ul>
      </div>)}
    </div>
  </section>
}

const CardBlockers = ({ card, popup, error, ...props }) => {
  const content = <KanbanQuery devId="kbblockers" query={BLOCKERS_QUERY} variables={{ cardId: card.id }}><BlockerList {...props} epic={card.epic} onDone={popup?.close} /></KanbanQuery>
  if (!popup) return content
  return <div role="dialog" aria-modal="true" aria-label="Review blockers">
    <h2 tabIndex={-1} ref={focusHeading}>Review blockers</h2>
    {error && <p className="kanban__error kanban__editor-error" role="alert">{error}</p>}
    {content}
  </div>
}

const focusHeading = heading => heading?.focus()

export default CardBlockers
