import { Badge, Button, DevScope } from 'component-library'
import { councilStage, decisionSummary } from '../common/councilFormat'
import CopyButton from '../common/CopyButton'
import { asText, formatTime, statusLabel, targetLabel } from '../common/visionModeFormat'
import useRegistry from '../useRegistry'
import CouncilDeliberation, { ProposalVotes } from './CouncilDeliberation'
import RunAnalyticsAction from './RunAnalytics/RunAnalyticsAction'
import RunReference, { getRunReference } from './RunReference'
import RunRecovery from './RunRecovery'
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
    <DevScope id="yud76ge" state={{ member: member.id }}>
      <div className="council__ballot">
        <div className="council__vote-heading row">
          <strong className="council__member-name" title={targetLabel(member)}>{name}</strong>
          <Badge size="small" variant={variant}>{label}</Badge>
          {member.sessionId && (
            <Button size="sm" variant="ghost" aria-label={`Open session for ${name}`} onClick={onOpen} devId="vggimp0">Open session</Button>
          )}
        </div>
        {ballot?.reason && <p className="council__text">{ballot.reason}</p>}
        {ballot?.questions?.length > 0 && (
          <ul>{ballot.questions.map((question, index) => <li key={index}>{question}</li>)}</ul>
        )}
        {ballot?.raw && <details><summary>Raw ballot</summary><pre className="council__text">{ballot.raw}</pre></details>}
      </div>
    </DevScope>
  )
}

const CouncilRound = ({ run, round, latest, deliberation, memberName, proposalName, onOpenSession }) => {
  const { proposal, ballots = [], resolutions = [], votes = [] } = round
  const approvals = ballots.filter(ballot => ballot.valid && ballot.approve).length
  const pending = run.status === 'running' && !round.endedAt && latest
  return (
    <DevScope id="bmxq9ac" state={{ round: round.number }}>
      <details className="council__round" open={latest}>
        <summary>
          Round {round.number}
          {deliberation && (resolutions.length ? ` · ${decisionSummary(resolutions)}` : ` · Votes ${votes.length}`)}
          {proposal && ` · ${approvals} / ${run.members.length} ${deliberation ? 'ratification ' : ''}approvals`}
        </summary>
        {deliberation && <ProposalVotes round={round} proposals={run.proposals || []} memberName={memberName} proposalName={proposalName} />}
        {proposal ? (
          <details className="council__proposal" open={deliberation && latest}>
            <summary>
              {deliberation ? 'Exact combined proposal for ratification' : 'Proposal'}
              {proposal.proposerId && ` by ${memberName(proposal.proposerId)}`}{proposal.decision && ` · ${proposal.decision}`}
            </summary>
            {proposal.proposalIds?.length > 0 && <p className="hint">Includes {proposal.proposalIds.map(id => `${proposalName(id)} (${id})`).join(', ')}</p>}
            <pre className="council__text">{proposal.text}</pre>
            <p className="hint council__hash">
              Proposal {proposal.id} · SHA-256 {proposal.sha256}
              {deliberation && (
                <DevScope id="pi3vc8q">
                  <CopyButton className="run-reference__copy" label="Copy exact combined proposal" text={proposal.text} />
                </DevScope>
              )}
            </p>
          </details>
        ) : (
          <p className="hint">{pending ? 'No proposal for ratification yet.' : 'No proposal was submitted for ratification.'}</p>
        )}
        {deliberation && proposal && <h4>Ratification ballots</h4>}
        {(proposal || ballots.length > 0) && run.members.map(member => (
          <MemberVote key={member.id} member={member} name={memberName(member.id)}
            ballot={ballots.find(ballot => ballot.memberId === member.id)}
            pending={pending && !member.error}
            onOpen={() => onOpenSession(run.workspaceId, member.sessionId)} />
        ))}
      </details>
    </DevScope>
  )
}

const CouncilResult = ({ workspaceId, run, onOpenSession, busy, onStop, onRefresh, onBusyChange }) => {
  const { modes } = useRegistry(workspaceId)
  const reference = getRunReference('council', run.id)
  const running = run.status === 'running'
  const deliberation = Array.isArray(run.proposals) || Boolean(run.cycleKey)
  const proposalNames = new Map(run.proposals?.map((proposal, index) => [proposal.id, `Proposal ${index + 1}`]))
  const proposalName = id => proposalNames.get(id) || id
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
          <DevScope id="dsmx6pm">
            <RunAnalyticsAction key={run.id} workspaceId={workspaceId} modes={modes} mode="council" groupId={run.id} />
          </DevScope>
          {running && onStop && <Button disabled={busy} onClick={onStop} devId="xbl3ugb">Stop council</Button>}
        </div>
        <p className="hint" title={reference ?? run.id}>
          {formatTime(run.createdAt)} · {running && `${deliberation ? councilStage(run.phase) : statusLabel(run.phase)} · `}{run.rounds.length} / {run.configuration.maxRounds} rounds · {run.members.length} members
        </p>
        {(onStop || reference) && <p className="hint">Run <RunReference kind="council" id={run.id} /></p>}
        {run.reason && <DevScope id="3emfcwc"><p role="status">{run.reason}</p></DevScope>}
        {onRefresh && run.recovery && (
          <RunRecovery key={`${run.id}:${run.recovery.token}`} run={run} busy={busy} onRefresh={onRefresh} onBusyChange={onBusyChange} />
        )}
        <DevScope id="tn0lta7">
          <details><summary>Original prompt</summary><pre className="council__text">{run.prompt}</pre></details>
        </DevScope>
        {run.message && (
          <DevScope id="somyh77">
            <details open={Boolean(onStop)}><summary>Agreed message</summary><pre className="council__text">{run.message}</pre></details>
          </DevScope>
        )}
        {deliberation && <CouncilDeliberation run={run} memberName={memberName} proposalName={proposalName} onOpenSession={onOpenSession} />}
        <h3>Rounds and votes</h3>
        {!latest && <p className="hint">{running ? 'Voting has not started yet.' : 'Voting did not start.'}</p>}
        {[...run.rounds].reverse().map(round => (
          <CouncilRound key={round.number} run={run} round={round} latest={round === latest} deliberation={deliberation}
            memberName={memberName} proposalName={proposalName} onOpenSession={onOpenSession} />
        ))}
        <h3>Independent answers</h3>
        {run.members.map(member => {
          const error = member.error || run.recovery?.seats.find(seat => seat.memberId === member.id && seat.phase === 'answer')?.error
          return (
            <DevScope key={member.id} id="2e7oa1u" state={{ member: member.id }}>
              <details>
                <summary className="council__member-name" title={member.id}>
                  {memberName(member.id)} · {targetLabel(member)}{error ? ' · failed' : member.answer ? ' · answered' : running ? ' · pending' : ' · no answer'}
                </summary>
                {member.sessionId && <Button variant="ghost" size="sm" onClick={() => onOpenSession(run.workspaceId, member.sessionId)} devId="aguz22u">Open session {member.sessionId}</Button>}
                {error && <p className="council__text hint--error">{asText(error)}</p>}
                {member.stopError && <p className="hint hint--error">Could not stop member: {member.stopError}</p>}
                {member.answer && <pre className="council__text">{member.answer}</pre>}
              </details>
            </DevScope>
          )
        })}
      </section>
    </DevScope>
  )
}

export default CouncilResult
