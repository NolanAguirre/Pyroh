import { Badge } from 'component-library'

const variants = { approve: 'success', defer: 'warning', deny: 'danger' }

export const CouncilDecision = ({ decision }) => {
  return <Badge size="small" variant={variants[decision] || 'neutral'}>{decision}</Badge>
}

export const CouncilVote = ({ vote, name, proposalName = id => id }) => {
  return (
    <div className="council__ballot">
      <div className="council__vote-heading row">
        <strong title={vote.memberId}>{name || vote.memberId}</strong>
        <CouncilDecision decision={vote.decision} />
      </div>
      {vote.reason && <p className="council__text">{vote.reason}</p>}
      {vote.dependsOn?.length > 0 && <p className="hint">Depends on {vote.dependsOn.map(proposalName).join(', ')}</p>}
      {vote.conflictsWith?.length > 0 && <p className="hint">Conflicts with {vote.conflictsWith.map(proposalName).join(', ')}</p>}
      {vote.compatibleWith?.length > 0 && <p className="hint">Compatible with {vote.compatibleWith.map(proposalName).join(', ')}</p>}
    </div>
  )
}
