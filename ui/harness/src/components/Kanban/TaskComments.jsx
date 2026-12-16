import { COMMENTS_QUERY, useKanbanApi } from './api'
import { useState } from 'react'
import { Button, FormTextarea, DevScope } from 'component-library'
import KanbanQuery from './KanbanQuery'
import { blockerText, ResolveBlocker } from './CardBlockers'

const CommentComposer = ({ devId, reply = false, busy, onPost, onCancel, postDevId, cancelDevId }) => {
  const [body, setBody] = useState('')
  const [isBlocker, setIsBlocker] = useState(false)
  return <DevScope id={devId}><form className="comment-composer" onSubmit={async (event) => {
    event.preventDefault()
    if (!busy && body.trim() && await onPost(body.trim(), isBlocker)) {
      setBody('')
      setIsBlocker(false)
    }
  }}>
    <label>{reply ? 'Your reply' : 'Add a comment'}
      <DevScope id="g5anvho"><FormTextarea field={{ value: body, onChange: (event) => setBody(event.target.value) }}
        rows={3} maxLength={20000} required disabled={busy} autoFocus={reply}
        placeholder={reply ? 'Write a reply…' : 'Write a comment…'} /></DevScope>
    </label>
    <div className="kanban__comment-actions">
      {!reply && <label className="kanban__blocker-toggle"><input type="checkbox" checked={isBlocker} disabled={busy}
        onChange={event => setIsBlocker(event.target.checked)} />Post as blocker</label>}
      {onCancel && <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={onCancel} devId={cancelDevId}>Cancel reply</Button>}
      <Button type="submit" size="sm" disabled={busy || !body.trim()} devId={postDevId}>{reply ? 'Post reply' : isBlocker ? 'Post blocker' : 'Post comment'}</Button>
    </div>
  </form></DevScope>
}

const CommentText = ({ item }) => {
  return <>
  <strong className="kanban__comment-author">{item.userByAuthorId?.name || 'Unknown author'}</strong>
  <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
  {item.isBlocker && <strong className={item.blockerResolved ? 'kanban__blocker-closed' : 'kanban__blocker-badge'}>
    {item.blockerResolved ? 'Resolved blocker' : 'Open blocker'}
  </strong>}
  <p className="kanban__comment-body">{item.isBlocker ? blockerText(item) : item.body}</p>
</>
}

const CommentList = ({ devId, user, cardId, busy, onChange, allCardComments }) => {
  const { addComment, addReply, markBlocker } = useKanbanApi()
  const comments = allCardComments.nodes
  const [replyTo, setReplyTo] = useState(null)
  const [blockersOnly, setBlockersOnly] = useState(false)
  const blockers = comments.filter(comment => comment.isBlocker)
  const visible = blockersOnly ? blockers : comments
  const post = async (body, isBlocker, commentId = null) => {
    const result = await onChange(() => commentId
      ? addReply(commentId, body, user.id)
      : addComment(cardId, body, user.id, isBlocker))
    if (!result) return false
    if (commentId) setReplyTo(null)
    else if (!isBlocker) setBlockersOnly(false)
    return true
  }

  return <DevScope id={devId}>
    <section className="kanban__task-comments" aria-label="Task comments" aria-busy={busy}>
      <div className="kanban__comments-heading row">
        <h3>Comments</h3>
        <label className="kanban__blocker-toggle"><input type="checkbox" checked={blockersOnly}
          onChange={event => setBlockersOnly(event.target.checked)} />Blockers only ({blockers.length})</label>
      </div>
      {blockersOnly && <p className="kanban__comments-empty">Open and resolved blockers on this card. Changing a blocker does not restart a run.</p>}
      <>
        {!visible.length && <p className="kanban__comments-empty">{blockersOnly ? 'No blocker comments yet.' : 'No comments yet.'}</p>}
        <ol className="kanban__comment-list">
          {visible.map((comment) => <li key={comment.id}>
            <DevScope id="psyifuu" state={{ comment: comment.id }}>
              <article className="kanban__task-comment">
                <CommentText item={comment} />
                <div className="kanban__comment-tools row">
                  <Button type="button" size="sm" variant="ghost" disabled={busy} aria-expanded={replyTo === comment.id} onClick={() => setReplyTo(comment.id)} devId="asme6ii">Reply</Button>
                  <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onChange(() => markBlocker(comment.id, !comment.isBlocker))}>
                    {comment.isBlocker ? 'Unmark blocker' : 'Mark as blocker'}
                  </Button>
                  {comment.isBlocker && <ResolveBlocker comment={comment} busy={busy} onChange={onChange} />}
                </div>
                {comment.commentRepliesByCommentId.nodes.length > 0 && <ol className="kanban__comment-replies" aria-label="Replies">
                  {comment.commentRepliesByCommentId.nodes.map((reply) => <DevScope key={reply.id} id="6a3ddyx" state={{ reply: reply.id }}><li><CommentText item={reply} /></li></DevScope>)}
                </ol>}
                {replyTo === comment.id && <CommentComposer devId="df7puyi" key={comment.id} reply busy={busy} onPost={(body) => post(body, false, comment.id)} onCancel={() => setReplyTo(null)} postDevId="93vzk32" cancelDevId="jw1w1wh" />}
              </article>
            </DevScope>
          </li>)}
        </ol>
        <CommentComposer devId="ckplxvc" busy={busy} onPost={post} postDevId="60hzulj" />
      </>
    </section>
  </DevScope>
}

const TaskComments = (props) => {
  return <KanbanQuery devId="h24omc3" query={COMMENTS_QUERY} variables={{ cardId: props.cardId }}><CommentList {...props} /></KanbanQuery>
}

export default TaskComments
