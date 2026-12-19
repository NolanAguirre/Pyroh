import { useEffect, useState } from 'react'
import { Button } from 'component-library'
import api from '../api'
import { formatTime } from '../common/visionModeFormat'
import { CouncilDecision, CouncilVote } from './CouncilDecision'
import './Council.css'

const HistoryItem = ({ item }) => {
  return (
    <details className="council__round">
      <summary>
        <CouncilDecision decision={item.status} />
        <span className="council__history-text">{item.text}</span>
        <span className="council__metadata hint">
          {formatTime(item.updatedAt)} · Deferrals {item.deferralCount} · Rediscoveries {item.rediscoveryCount}
        </span>
      </summary>
      {item.rationale && <p className="council__text"><strong>Rationale</strong> {item.rationale}</p>}
      {item.reason && <p className="council__text"><strong>Decision reason</strong> {item.reason}</p>}
      {item.votes.map(vote => <CouncilVote key={vote.memberId} vote={vote} />)}
      {!item.votes.length && <p className="hint">No recorded votes.</p>}
    </details>
  )
}

const HistoryPage = ({ workspaceId }) => {
  const [offsets, setOffsets] = useState([0])
  const [page, setPage] = useState(null)
  const [error, setError] = useState('')
  const offset = offsets.at(-1)

  useEffect(() => {
    const controller = new AbortController()
    setPage(null)
    setError('')
    api.getCouncilHistory(workspaceId, offset, { signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted) setPage(result)
      })
      .catch(cause => {
        if (!controller.signal.aborted) setError(cause.message)
      })
    return () => controller.abort()
  }, [workspaceId, offsets])

  const loading = !page && !error
  return (
    <div className="council__history-body column" aria-busy={loading}>
      <div className="council__vote-heading row">
        <Button size="sm" disabled={loading || offsets.length === 1} onClick={() => setOffsets(offsets.slice(0, -1))}>Previous</Button>
        <span aria-live="polite">Page {offsets.length}</span>
        <Button size="sm" disabled={page?.next == null} onClick={() => setOffsets([...offsets, page.next])}>Next</Button>
        <Button variant="ghost" size="sm" disabled={loading} onClick={() => setOffsets([...offsets])}>{error ? 'Retry' : 'Refresh history'}</Button>
      </div>
      {loading && <p className="hint" role="status">Loading decisions…</p>}
      {error && <p className="hint hint--error" role="alert">Could not load decisions. {error}</p>}
      {page && !page.items.length && <p className="hint">No decisions on this page.</p>}
      {page?.items.map(item => <HistoryItem key={item.id} item={item} />)}
    </div>
  )
}

const CouncilHistory = ({ workspaceId }) => {
  const [expanded, setExpanded] = useState(false)
  return (
    <details className="council__history card-section" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Workspace decision history</summary>
      {expanded && <HistoryPage key={workspaceId} workspaceId={workspaceId} />}
    </details>
  )
}

export default CouncilHistory
