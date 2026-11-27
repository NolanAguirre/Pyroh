import { Button } from 'component-library'
import './ForkConversation.css'

const ForkConversation = ({ conversation, disabled, onFork }) => {
  const native = conversation?.can_fork_native === true
  const known = typeof conversation?.can_fork_native === 'boolean'
  const label = native ? 'Fork chat (native)' : known ? 'Fork chat (replay)' : 'Fork chat'
  const description = native
    ? 'Start a separate chat from the saved response. The original chat stays unchanged.'
    : known
      ? 'Copy the available context using replay compatibility. Older tool results may be missing.'
      : 'Start a separate chat from this conversation.'

  return (
    <span className="row fork-conversation" title={description}>
      <Button devId="forkchat" type="button" variant="ghost" size="sm" disabled={disabled || !conversation || !onFork} onClick={() => onFork()}>{label}</Button>
    </span>
  )
}

export default ForkConversation
