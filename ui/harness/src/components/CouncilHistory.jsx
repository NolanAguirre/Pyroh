import { useEffect, useState } from 'react'
import { Button, DevScope } from 'component-library'
import api from '../api'
import { formatTime } from '../common/visionModeFormat'
import { CouncilDecision, CouncilVote } from './CouncilDecision'
import './Council.css'

const HistoryItem = ({ item }) => {
  return (
    <DevScope id="ir4ux7n" state={{ item: item.id }}>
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
    </DevScope>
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
        <Button size="sm" disabled={loading || offsets.length === 1} onClick={() => setOffsets(offsets.slice(0, -1))} devId="wqw2vcz">Previous</Button>
        <span aria-live="polite">Page {offsets.length}</span>
        <Button size="sm" disabled={page?.next == null} onClick={() => setOffsets([...offsets, page.next])} devId="hlh2vjk">Next</Button>
        <Button variant="ghost" size="sm" disabled={loading} onClick={() => setOffsets([...offsets])} devId="umillnt">{error ? 'Retry' : 'Refresh history'}</Button>
      </div>
      {loading && <DevScope id="znd56nx"><p className="hint" role="status">Loading decisions…</p></DevScope>}
      {error && <DevScope id="lkxzt9k"><p className="hint hint--error" role="alert">Could not load decisions. {error}</p></DevScope>}
      {page && !page.items.length && <DevScope id="sngdpga"><p className="hint">No decisions on this page.</p></DevScope>}
      {page?.items.map(item => <HistoryItem key={item.id} item={item} />)}
    </div>
  )
}

const CouncilHistory = ({ workspaceId, devId = 'h7k376b' }) => {
  const [expanded, setExpanded] = useState(false)
  return (
    <DevScope id={devId} state={{ expanded: expanded || undefined }}>
      <details className="council__history card-section" onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary>Workspace decision history</summary>
        {expanded && <HistoryPage key={workspaceId} workspaceId={workspaceId} />}
      </details>
    </DevScope>
  )
}

export default CouncilHistory
