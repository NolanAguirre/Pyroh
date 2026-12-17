import { Badge, Button, DevScope } from 'component-library'
import { formatTime, statusLabel, targetLabel } from '../common/visionModeFormat'
import useRegistry from '../useRegistry'
import RunAnalyticsAction from './RunAnalytics/RunAnalyticsAction'
import RunReference, { getRunReference } from './RunReference'
import './Council.css'

const voteStatus = (ballot, pending) => {
  if (!ballot) return [pending ? 'Pending' : 'No vote', 'neutral']
  if (!ballot.valid) return ['Invalid ballot', 'danger']
  if (ballot.humanRequired) return ['Human input needed', 'warning']
  if (ballot.vote) return [ballot.vote, ballot.approve ? 'success' : 'warning']
  return ballot.approve ? ['Approved', 'success'] : ['Rejected', 'danger']
}

const MemberVote = ({ name, member, ballot, pending, onOpen }) => {
  const [label, variant] = voteStatus(ballot, pending)
  return (
    <div className="council__ballot">
      <div className="council__vote-heading row">
        <strong className="council__member-name" title={targetLabel(member)}>{name}</strong>
        <Badge size="small" variant={variant}>{label}</Badge>
        {member.sessionId && (
          <Button size="sm" variant="ghost" aria-label={`Open session for ${name}`} onClick={onOpen}>Open session</Button>
        )}
      </div>
      {ballot?.reason && <p className="council__text">{ballot.reason}</p>}
      {ballot?.questions?.length > 0 && (
        <ul>{ballot.questions.map((question, index) => <li key={index}>{question}</li>)}</ul>
      )}
      {ballot?.raw && <details><summary>Raw ballot</summary><pre className="council__text">{ballot.raw}</pre></details>}
    </div>
  )
}

const CouncilResult = ({ workspaceId, run, onOpenSession, busy, onStop }) => {
  const { modes } = useRegistry(workspaceId)
  const reference = getRunReference('council', run.id)
  const running = run.status === 'running'
  const memberName = id => {
    const configured = run.configuration.members.find(member => member.id === id)
    const member = run.members.find(item => item.id === id)
    return configured?.name?.trim() || member?.name?.trim() || id
  }
  const latest = run.rounds.at(-1)
  return (
    <DevScope id="ut43nr3" state={{ run: run.id, status: run.status }}>
      <section className="council__result card-section column">
        <div className="council__vote-heading row">
          <h2>{statusLabel(run.status)}</h2>
          <RunAnalyticsAction key={run.id} workspaceId={workspaceId} modes={modes} mode="council" groupId={run.id} />
          {running && onStop && <Button disabled={busy} onClick={onStop}>Stop council</Button>}
        </div>
        <p className="hint" title={reference ?? run.id}>
          {formatTime(run.createdAt)} · {running && `${statusLabel(run.phase)} · `}{run.rounds.length} / {run.configuration.maxRounds} rounds · {run.members.length} members
        </p>
        {(onStop || reference) && <p className="hint">Run <RunReference kind="council" id={run.id} /></p>}
        {run.reason && <p role="status">{run.reason}</p>}
        <details><summary>Original prompt</summary><pre className="council__text">{run.prompt}</pre></details>
        {run.message && <details open={Boolean(onStop)}><summary>Agreed message</summary><pre className="council__text">{run.message}</pre></details>}
        <h3>Rounds and votes</h3>
        {!latest && <p className="hint">{running ? 'Collecting independent answers before voting starts.' : 'Voting did not start.'}</p>}
        {[...run.rounds].reverse().map(round => {
          const { proposal, ballots } = round
          const approvals = ballots.filter(ballot => ballot.valid && ballot.approve).length
          return (
            <details key={proposal.id} className="council__round" open={round === latest}>
              <summary>Round {round.number} · {approvals} / {run.members.length} approvals</summary>
              <details className="council__proposal">
                <summary>Proposal by {memberName(proposal.proposerId)}{proposal.decision && ` · ${proposal.decision}`}</summary>
                <pre className="council__text">{proposal.text}</pre>
                <p className="hint council__hash">Proposal {proposal.id} · SHA-256 {proposal.sha256}</p>
              </details>
              {run.members.map(member => (
                <MemberVote key={member.id} member={member} name={memberName(member.id)}
                  ballot={ballots.find(ballot => ballot.memberId === member.id)}
                  pending={running && !round.endedAt && !member.error}
                  onOpen={() => onOpenSession(run.workspaceId, member.sessionId)} />
              ))}
            </details>
          )
        })}
        <h3>Independent answers</h3>
        {run.members.map(member => (
          <details key={member.id}>
            <summary className="council__member-name" title={member.id}>
              {memberName(member.id)} · {targetLabel(member)}{member.error ? ' · failed' : member.answer ? ' · answered' : running ? ' · pending' : ' · no answer'}
            </summary>
            {member.sessionId && <Button variant="ghost" size="sm" onClick={() => onOpenSession(run.workspaceId, member.sessionId)}>Open session {member.sessionId}</Button>}
            {member.error && <p className="hint hint--error">{member.error}</p>}
            {member.stopError && <p className="hint hint--error">Could not stop member: {member.stopError}</p>}
            {member.answer && <pre className="council__text">{member.answer}</pre>}
          </details>
        ))}
      </section>
    </DevScope>
  )
}

export default CouncilResult
