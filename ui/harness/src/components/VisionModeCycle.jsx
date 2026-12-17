import { Button, DevScope } from 'component-library'
import { asText, formatTime, hasText, statusLabel, targetLabel } from '../common/visionModeFormat'
import RunReference from './RunReference'

const ballotLabel = (ballot) => (!ballot.valid ? 'invalid ballot' : ballot.humanRequired ? 'human required' : ballot.approve ? 'approved' : 'rejected')
const roundCount = (rounds) => (Array.isArray(rounds) ? rounds.length : rounds)
const proposalText = (proposal) => (proposal && typeof proposal === 'object' && typeof proposal.text === 'string' ? proposal.text : asText(proposal))

const VisionModeCycle = ({ devId, cycle, open, active, workspaceId, onOpenSession }) => {
  const summaries = cycle.summaries || []
  const { council, implementation, statusRefresh } = cycle
  const ballots = council?.ballots || []
  const rounds = roundCount(council?.rounds)

  return (
    <DevScope id={devId} state={{ cycle: cycle.number, attempt: cycle.attempt, active: active || undefined }}>
      <details className="vision-mode__cycle" open={open}>
        <summary>
          Cycle {cycle.number}{cycle.attempt > 1 ? ` · attempt ${cycle.attempt}` : ''}
          {cycle.startedAt ? ` · started ${formatTime(cycle.startedAt)}` : ''}
          {cycle.endedAt ? ` · ended ${formatTime(cycle.endedAt)}` : active ? ' · in progress' : ''}
        </summary>
        <div className="vision-mode__cycle-body column">
          <h3>Summaries</h3>
          {!summaries.length && <p className="hint">No summaries yet.</p>}
          {summaries.map((summary, index) => (
            <div key={`${summary.memberId}-${index}`} className="vision-mode__entry">
              <strong>{summary.memberId} · {targetLabel(summary)} · {statusLabel(summary.status)}</strong>
              {summary.sessionId && <Button variant="ghost" size="sm" onClick={() => onOpenSession(workspaceId, summary.sessionId)}>Open session {summary.sessionId}</Button>}
              {hasText(summary.error) && <p className="hint hint--error">{asText(summary.error)}</p>}
              {hasText(summary.brief) && <details><summary>Brief</summary><pre className="vision-mode__text">{asText(summary.brief)}</pre></details>}
            </div>
          ))}
          <h3>Council decision</h3>
          {!council ? <p className="hint">Not started.</p> : (
            <div className="vision-mode__entry">
              <strong>{statusLabel(council.status)}</strong>
              <p className="hint">
                {hasText(rounds) ? `${rounds} ${rounds === 1 ? 'round' : 'rounds'}` : 'No rounds yet'}
                {council.runId ? <> · council run <RunReference kind="council" id={council.runId} /></> : ''}
              </p>
              {hasText(council.reason) && <p className="vision-mode__text">{asText(council.reason)}</p>}
              {hasText(council.handoff) && (
                <>
                  <h4>Agreed handoff</h4>
                  <pre className="vision-mode__text">{asText(council.handoff)}</pre>
                </>
              )}
              {council.status !== 'agreed' && hasText(council.proposal) && (
                <details><summary>Last proposal</summary><pre className="vision-mode__text">{proposalText(council.proposal)}</pre></details>
              )}
              {council.status !== 'agreed' && ballots.map((ballot, index) => (
                <div key={`${ballot.memberId}-${index}`} className="vision-mode__entry">
                  <strong>{ballot.memberId}: {ballotLabel(ballot)}</strong>
                  {hasText(ballot.reason) && <p className="vision-mode__text">{asText(ballot.reason)}</p>}
                  {Array.isArray(ballot.questions) && ballot.questions.length > 0 && (
                    <ul className="vision-mode__list">
                      {ballot.questions.map((question, position) => <li key={position}>{asText(question)}</li>)}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}
          <h3>Implementation</h3>
          {!implementation ? <p className="hint">Not started.</p> : (
            <div className="vision-mode__entry">
              <strong>{targetLabel(implementation)} · {statusLabel(implementation.status)}</strong>
              {implementation.sessionId && <Button variant="ghost" size="sm" onClick={() => onOpenSession(workspaceId, implementation.sessionId)}>Open session {implementation.sessionId}</Button>}
              {hasText(implementation.error) && <p className="hint hint--error">{asText(implementation.error)}</p>}
              {hasText(implementation.result) && <pre className="vision-mode__text">{asText(implementation.result)}</pre>}
            </div>
          )}
          <h3>Status refresh</h3>
          {!statusRefresh ? <p className="hint">Not started.</p> : (
            <div className="vision-mode__entry">
              <strong>{statusLabel(statusRefresh.status)}</strong>
              <p className="hint">
                {statusRefresh.updated === true ? 'The current-status document was updated.'
                  : statusRefresh.updated === false ? 'The current-status document was not updated.'
                    : 'No current-status update reported yet.'}
              </p>
              {statusRefresh.visionChanged === true && <p className="hint hint--warn" role="status">The vision document changed during this cycle.</p>}
              {hasText(statusRefresh.error) && <p className="hint hint--error">{asText(statusRefresh.error)}</p>}
              {hasText(statusRefresh.result) && <pre className="vision-mode__text">{asText(statusRefresh.result)}</pre>}
            </div>
          )}
          {hasText(cycle.outcome) && (
            <>
              <h3>Outcome</h3>
              <p className="vision-mode__text">{asText(cycle.outcome)}</p>
            </>
          )}
        </div>
      </details>
    </DevScope>
  )
}

export default VisionModeCycle
