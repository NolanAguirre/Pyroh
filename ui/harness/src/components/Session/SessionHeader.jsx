import { useEffect, useState } from 'react'
import { Badge, Button, DevScope, FolderIcon } from 'component-library'
import { Icon, ICONS } from './icons'
import ChatAction from '../../common/ChatAction'
import { providerLabel } from '../../common/providers'

const STATUS_VARIANT = {
  idle: 'neutral',
  running: 'info',
  awaiting_input: 'warning',
  paused: 'warning',
  disconnected: 'danger',
  stopped: 'neutral',
  finished: 'success',
  error: 'danger',
  queued: 'info',
  subagent: 'info',
}

const SessionHeader = ({ devId, session, status, isBusy, disconnected, busy, sideOpen, onScrollToBottom, onPause, onResume, onStop, onToggleSide }) => {
  const queued = status === 'queued'
  const [detailsOpen, setDetailsOpen] = useState(false)

  useEffect(() => {
    if (!detailsOpen) return
    const timer = setTimeout(() => setDetailsOpen(false), 5000)
    return () => clearTimeout(timer)
  }, [detailsOpen])

  return (
  <DevScope id={devId} state={{ sessionId: session.id, status }}>
  <header className="session-view__header">
    <Button
      type="button"
      variant="ghost"
      size="sm"
      addClassName="session-view__title"
      title={detailsOpen ? 'Hide session details' : 'Show effort and paths for 5 seconds'}
      aria-expanded={detailsOpen}
      aria-controls={detailsOpen ? `session-details-${session.id}` : undefined}
      onClick={() => setDetailsOpen(open => !open)}
    >
      <Badge size="small" variant={STATUS_VARIANT[status] || 'neutral'}>{status}</Badge>
      <span className="session-view__provider">
        {session.name ? `${session.name} · ` : ''}
        {providerLabel(session.provider)}
        {session.model ? ` · ${modelLabel(session.model)}` : ''}
      </span>
      <Icon d={ICONS.chevronDown} />
    </Button>
    <div className="session-view__controls">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={onScrollToBottom}
        devId="hr5d8k2"
        title="Scroll to bottom"
        aria-label="Scroll to bottom"
      >
        <ChatAction icon={<Icon d={ICONS.arrowDown} />} />
      </Button>
      <Button
        variant="secondary"
        size="sm"
        addClassName="session-view__pause"
        onClick={onPause}
        disabled={busy || !isBusy || queued}
        devId="hr8c4n1"
        title="Pause"
        aria-label="Pause"
      >
        <ChatAction icon={<Icon d={ICONS.pause} />} />
      </Button>
      <Button
        variant="secondary"
        size="sm"
        onClick={onResume}
        disabled={busy || isBusy || queued}
        devId="hr6p0s5"
        title={disconnected ? 'Reconnect and resume' : 'Resume'}
        aria-label={disconnected ? 'Reconnect and resume' : 'Resume'}
      >
        <ChatAction icon={<Icon d={ICONS.resume} />} />
      </Button>
      <Button
        variant="danger"
        size="sm"
        onClick={onStop}
        disabled={busy || status === 'stopped'}
        devId="hr3l7q9"
        title="Stop"
        aria-label="Stop"
      >
        <ChatAction icon={<Icon d={ICONS.stop} />} />
      </Button>
      <Button
        type="button"
        variant={sideOpen ? 'secondary' : 'ghost'}
        size="sm"
        onClick={onToggleSide}
        devId="h8w4c1x"
        aria-expanded={sideOpen}
        aria-controls={`session-inspector-${session.id}`}
        title={sideOpen ? 'Collapse inspector' : 'Expand inspector'}
        aria-label={sideOpen ? 'Collapse inspector' : 'Expand inspector'}
      >
        <ChatAction icon={<Icon d={ICONS.panel} />} />
      </Button>
    </div>
    {detailsOpen && (
      <div id={`session-details-${session.id}`} className="session-view__details">
        {['codex', 'grok', 'claude'].map(provider => {
          const effort = session[provider]?.reasoningEffort
          return effort && <Badge key={provider} size="small" variant="neutral">{effort}</Badge>
        })}
        <span className="session-view__cwd">
          <FolderIcon size={12} className="session-view__folder-icon" />
          {session.cwd}
        </span>
        {session.logPath && <span className="session-view__path-sub">log: {session.logPath}</span>}
      </div>
    )}
  </header>
  </DevScope>
  )
}

export default SessionHeader
import { modelLabel } from '../../common/modelLabel'
