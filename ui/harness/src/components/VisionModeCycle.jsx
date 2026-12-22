import { useState } from 'react'
import { Button, DevScope } from 'component-library'
import api from '../api'
import { runHref } from '../appUrl'
import { councilStage } from '../common/councilFormat'
import { splitId } from '../common/serviceRoutes'
import { asText, formatTime, hasText, statusLabel, targetLabel } from '../common/visionModeFormat'
import CouncilResult from './CouncilResult'
import { sessionLink } from './RunAnalytics/sessionLink'
import RunReference from './RunReference'
import useRunDetails from './useRunDetails'

const ballotLabel = (ballot) => (!ballot.valid ? 'invalid ballot' : ballot.humanRequired ? 'human required' : ballot.approve ? 'approved' : 'rejected')
const roundCount = (rounds) => (Array.isArray(rounds) ? rounds.length : rounds)
const proposalText = (proposal) => (proposal && typeof proposal === 'object' && typeof proposal.text === 'string' ? proposal.text : asText(proposal))

const CycleCouncil = ({ runId, status, workspaceId, onOpenSession }) => {
  const [expanded, setExpanded] = useState(false)
  const { run, error } = useRunDetails(api.getCouncilRun, expanded ? runId : null, { parentStatus: status })
  return (
    <details className="vision-mode__council" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Full council details</summary>
      {error && <p className="hint hint--error" role="alert">Could not load council. {error} Retrying.</p>}
      {expanded && !run && !error && <p className="hint" role="status">Loading council…</p>}
      {run && run.workspaceId !== workspaceId && <p className="hint hint--error" role="alert">This council belongs to another workspace.</p>}
      {run && run.workspaceId === workspaceId && <CouncilResult workspaceId={workspaceId} run={run} onOpenSession={onOpenSession} />}
    </details>
  )
}

const VisionModeCycle = ({ devId, cycle, open, active, visionComplete, workspaceId, onOpenSession }) => {
  const [expanded, setExpanded] = useState(open)
  const summaries = cycle.summaries || []
  const { council, implementation, changelog, statusRefresh } = cycle
  const update = changelog || statusRefresh
  const legacy = !changelog && Boolean(statusRefresh)
  const documentName = legacy ? 'current-status' : 'changelog'
  const request = council?.request || (visionComplete && (council?.handoff || council?.proposal))
  const ballots = council?.ballots || []
  const rounds = roundCount(council?.rounds)
  const stage = council?.phase && council.status === 'running' ? councilStage(council.phase) : ''

  return (
    <DevScope id={devId} state={{ cycle: cycle.number, attempt: cycle.attempt, active: active || undefined }}>
      <details className="vision-mode__cycle" open={open} onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary>
          Cycle {cycle.number}{cycle.attempt > 1 ? ` · attempt ${cycle.attempt}` : ''}
          {cycle.startedAt ? ` · started ${formatTime(cycle.startedAt)}` : ''}
          {cycle.endedAt ? ` · ended ${formatTime(cycle.endedAt)}` : active ? ' · in progress' : ''}
          {stage && ` · ${stage}`}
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
              <strong>{statusLabel(council.status)}{stage && ` · ${stage}`}</strong>
              <p className="hint">
                {hasText(rounds) ? `${rounds} ${rounds === 1 ? 'round' : 'rounds'}` : 'No rounds yet'}
                {council.runId && (
                  <> · <a href={runHref(workspaceId, { kind: 'council', id: splitId(council.runId).id })} target="_blank" rel="noopener noreferrer">Open council</a> <RunReference kind="council" id={council.runId} /></>
                )}
              </p>
              {hasText(council.reason) && <p className="vision-mode__text">{asText(council.reason)}</p>}
              {request && (
                <>
                  <h4>Council request</h4>
                  <pre className="vision-mode__text">{proposalText(request)}</pre>
                </>
              )}
              {hasText(council.handoff) && council.handoff !== request && (
                <>
                  <h4>Agreed handoff</h4>
                  <pre className="vision-mode__text">{asText(council.handoff)}</pre>
                </>
              )}
              {council.status !== 'agreed' && hasText(council.proposal) && council.proposal !== request && (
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
              {expanded && council.runId && (
                <CycleCouncil key={council.runId} runId={council.runId} status={council.status} workspaceId={workspaceId} onOpenSession={onOpenSession} />
              )}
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
          <h3>{legacy ? 'Status refresh' : 'Changelog'}</h3>
          {!update ? <p className="hint">{active ? 'Not started.' : 'No changelog session recorded.'}</p> : (
            <div className="vision-mode__entry">
              <strong>{changelog && `Ask mode summary · ${targetLabel(changelog)} · `}{statusLabel(update.status)}</strong>
              {update.sessionId && <Button variant="ghost" size="sm" onClick={() => onOpenSession(workspaceId, update.sessionId)}>Open session {update.sessionId}</Button>}
              {changelog?.sessionId && changelog.runId && (
                <a href={sessionLink(workspaceId, changelog.sessionId, changelog.runId)} target="_blank" rel="noopener noreferrer">Open changelog transcript</a>
              )}
              <p className="hint">
                {update.updated === true ? `The ${documentName} document was updated.`
                  : update.updated === false ? `The ${documentName} document was not updated.`
                    : `No ${documentName} update reported.`}
              </p>
              {update.visionChanged === true && <p className="hint hint--warn" role="status">The vision document changed during this cycle.</p>}
              {hasText(update.error) && <p className="hint hint--error">{asText(update.error)}</p>}
              {hasText(update.result) && <pre className="vision-mode__text">{asText(update.result)}</pre>}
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
