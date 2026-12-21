import { Button, DevScope } from 'component-library'
import { asText, hasText } from '../common/visionModeFormat'
import { CouncilDecision, CouncilVote } from './CouncilDecision'

const Review = ({ memberId, name, assessment }) => {
  const details = Object.entries(assessment).filter(([key]) => key !== 'proposalId' && key !== 'reason')
  return (
    <div className="council__ballot">
      <strong title={memberId}>{name}</strong>
      <p className="council__text">{assessment.reason}</p>
      {details.length > 0 && (
        <details><summary>Assessment details</summary><pre className="council__text">{asText(Object.fromEntries(details))}</pre></details>
      )}
    </div>
  )
}

const ProposalReview = ({ proposal, label, reviews, memberName }) => {
  const assessments = reviews.flatMap(review => review.assessments
    .filter(item => item.proposalId === proposal.id)
    .map(assessment => ({ memberId: review.memberId, assessment })))
  return (
    <DevScope id="wcacjnn" state={{ proposal: proposal.id }}>
      <details className="council__round">
        <summary>
          {label} · {proposal.origin === 'harness' ? 'Harness' : memberName(proposal.proposerId)} · Reviews {assessments.length}
          <span className="council__preview">{proposal.text}</span>
        </summary>
        <pre className="council__text">{proposal.text}</pre>
        {proposal.rationale && <p className="council__text"><strong>Rationale</strong> {proposal.rationale}</p>}
        <p className="hint council__hash">ID {proposal.id} · SHA-256 {proposal.sha256}{proposal.ideaId && ` · Idea ${proposal.ideaId}`}</p>
        {assessments.map(({ memberId, assessment }) => (
          <Review key={memberId} memberId={memberId} name={memberName(memberId)} assessment={assessment} />
        ))}
      </details>
    </DevScope>
  )
}

const CouncilDeliberation = ({ run, memberName, proposalName, onOpenSession }) => {
  const { members, proposals = [], reviews = [], reviewers = [], questions = [], escalations = [], matcher } = run
  const answered = questions.filter(question => hasText(question.answer)).length
  const latest = run.rounds.at(-1)
  const reporterId = run.reporterSessionId || run.reporter?.sessionId || run.reporter?.id
  return (
    <DevScope id="26p2fx3" state={{ phase: run.phase || undefined }}>
      <h3>Deliberation</h3>
      <div className="council__stages" aria-label="Stage summary">
        <span>Answers <strong>{members.filter(member => member.answer).length} / {members.length}</strong></span>
        <span>Proposals <strong>{proposals.length}</strong></span>
        <span>Reviews <strong>{reviews.length} / {members.length}</strong></span>
        <span>Questions answered <strong>{answered} / {questions.length}</strong></span>
        {latest && <span>Round {latest.number} votes <strong>{latest.votes?.length ?? 0}</strong></span>}
        {latest?.proposal && <span>Ratification ballots <strong>{latest.ballots.length} / {members.length}</strong></span>}
      </div>
      {escalations.length > 0 && (
        <DevScope id="7b7rs6y" state={{ escalations: escalations.length }}>
          <section className="council__escalations" aria-label="Questions for you">
            <h3>Human input needed</h3>
            {escalations.map((item, index) => (
              <DevScope key={index} id="nn7g1yw" state={{ member: item.memberId, index }}>
                <div className="council__ballot">
                  <strong>{memberName(item.memberId)}</strong>
                  {item.reason && <p className="council__text">{item.reason}</p>}
                  {item.questions.length > 0 && <ul>{item.questions.map((question, position) => <li key={position}>{question}</li>)}</ul>}
                </div>
              </DevScope>
            ))}
          </section>
        </DevScope>
      )}
      {(reviewers.length > 0 || matcher?.id || reporterId) && (
        <details>
          <summary>Deliberation sessions</summary>
          <div className="council__sessions row">
            {matcher?.id && <Button size="sm" onClick={() => onOpenSession(run.workspaceId, matcher.id)} devId="ii7nqk8">Open matcher</Button>}
            {reviewers.map(session => {
              const name = memberName(session.memberId)
              const error = session.error || run.recovery?.seats.find(seat => seat.memberId === session.memberId && seat.phase === 'review')?.error
              return (
                <DevScope key={session.id || session.memberId} id="x15jsrk" state={{ session: session.id, member: session.memberId }}>
                  <div className="council__reviewer column">
                    {session.id ? (
                      <Button size="sm" onClick={() => onOpenSession(run.workspaceId, session.id)}>Open reviewer for {name}</Button>
                    ) : <strong>Reviewer for {name}</strong>}
                    {error && <p className="hint hint--error">{asText(error)}</p>}
                  </div>
                </DevScope>
              )
            })}
            {reporterId && <Button size="sm" onClick={() => onOpenSession(run.workspaceId, reporterId)} devId="xv6rw42">Open reporter</Button>}
          </div>
        </details>
      )}
      {run.matchWarning && <DevScope id="gw51ofh"><p role="status">{run.matchWarning}</p></DevScope>}
      <h3>Proposals and reviews</h3>
      {!proposals.length && <DevScope id="m0epi7e"><p className="hint">No proposals recorded.</p></DevScope>}
      {proposals.map(proposal => (
        <ProposalReview key={proposal.id} proposal={proposal} label={proposalName(proposal.id)} reviews={reviews} memberName={memberName} />
      ))}
      <details open={run.phase === 'clarify' || run.phase === 'investigate'}>
        <summary>Questions and answers · {answered} / {questions.length} answered</summary>
        {!questions.length && <DevScope id="9m82jq1"><p className="hint">No questions recorded.</p></DevScope>}
        {questions.map(question => (
          <DevScope key={question.id} id="k39fk7i" state={{ question: question.id }}>
            <div className="council__ballot">
              <strong>{memberName(question.from)} to {memberName(question.to)}{question.proposalId && ` · ${proposalName(question.proposalId)}`}</strong>
              <p className="council__text">{question.text}</p>
              {hasText(question.answer)
                ? <p className="council__text"><strong>{memberName(question.to)}</strong> {asText(question.answer)}</p>
                : <p className="hint">Unanswered</p>}
            </div>
          </DevScope>
        ))}
      </details>
    </DevScope>
  )
}

export const ProposalVotes = ({ round, proposals, memberName, proposalName }) => {
  const { votes = [], resolutions = [] } = round
  const ids = new Set([...proposals.map(item => item.id), ...votes.map(item => item.proposalId), ...resolutions.map(item => item.proposalId)])
  return (
    <div className="council__decisions column">
      {[...ids].map(id => {
        const proposal = proposals.find(item => item.id === id)
        const resolution = resolutions.find(item => item.proposalId === id)
        const choices = votes.filter(item => item.proposalId === id)
        return (
          <DevScope key={id} id="y0rquje" state={{ proposal: id }}>
            <details className="council__decision">
              <summary>
                {proposalName(id)} · {resolution ? <CouncilDecision decision={resolution.outcome} /> : 'No decision'} · Votes {choices.length}
                {resolution && (resolution.included ? ' · Included' : ' · Excluded')}
                {proposal && <span className="council__preview">{proposal.text}</span>}
              </summary>
              {proposal && <pre className="council__text">{proposal.text}</pre>}
              {resolution?.reason && <p className="council__text"><strong>Decision reason</strong> {resolution.reason}</p>}
              {choices.map(vote => (
                <CouncilVote key={vote.memberId} vote={vote} name={memberName(vote.memberId)} proposalName={proposalName} />
              ))}
            </details>
          </DevScope>
        )
      })}
    </div>
  )
}

export default CouncilDeliberation
