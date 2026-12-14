import { Button, DevScope } from 'component-library'
import './ForkConversation.css'

const ForkConversation = ({ devId, conversation, disabled, onFork }) => {
  const native = conversation?.can_fork_native === true
  const known = typeof conversation?.can_fork_native === 'boolean'
  const label = native ? 'Fork chat (native)' : known ? 'Fork chat (replay)' : 'Fork chat'
  const description = native
    ? 'Start a separate chat from the saved response. The original chat stays unchanged.'
    : known
      ? 'Copy the available context using replay compatibility. Older tool results may be missing.'
      : 'Start a separate chat from this conversation.'

  return (
    <DevScope id={devId} state={{ native, conversationId: conversation?.id || null }}>
      <span className="row fork-conversation" title={description}>
        <Button devId="c56wp4h" type="button" variant="ghost" size="sm" disabled={disabled || !conversation || !onFork} onClick={() => onFork(native ? 'native' : 'replay')}>{label}</Button>
        {native && <Button devId="ybcr16n" type="button" variant="ghost" size="sm" disabled={disabled || !onFork} title="Copy the available context if the saved provider response has expired. Older tool context may be incomplete." onClick={() => onFork('replay')}>Replay fork</Button>}
      </span>
    </DevScope>
  )
}

export default ForkConversation
