import { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Badge, DevScope, ScrollingText } from 'component-library'
import { ChevronIcon, Icon, PinIcon, RestoreIcon, STATUS_ICONS, TrashIcon } from './icons'
import { formatCompactNumber, formatDuration } from '../../format'
import { providerLabel } from '../../common/providers'
import { STATUS_VARIANT } from '../../common/sessionStatus'
import { modelLabel } from '../../common/modelLabel'
import { sidebarName } from './visionLabels'

const MINUTE_MS = 60 * 1000
const MAX_FORMAT_CACHE = 1024
const dateFormatter = new Intl.DateTimeFormat()
const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
})
const formattedTimestamps = new Map()

const formatInteractionDates = (timestamp, baseMs) => {
  const cached = formattedTimestamps.get(timestamp)
  if (cached) return cached
  const date = new Date(baseMs)
  const entry = {
    dateLabel: dateFormatter.format(date),
    fullLabel: dateTimeFormatter.format(date),
  }
  formattedTimestamps.set(timestamp, entry)
  if (formattedTimestamps.size > MAX_FORMAT_CACHE) {
    formattedTimestamps.delete(formattedTimestamps.keys().next().value)
  }
  return entry
}

// Share one 1s ticker across all recent rows; older rows only show a static date.
const clockListeners = new Set()
let clockNow = Date.now()
let clockTimer = null

const subscribeClock = (listener) => {
  clockListeners.add(listener)
  if (!clockTimer) {
    clockNow = Date.now()
    clockTimer = window.setInterval(() => {
      clockNow = Date.now()
      clockListeners.forEach(item => item())
    }, 1000)
  }
  return () => {
    clockListeners.delete(listener)
    if (!clockListeners.size && clockTimer) {
      window.clearInterval(clockTimer)
      clockTimer = null
    }
  }
}

const subscribeStatic = () => () => {}
const getClockNow = () => clockNow

const cacheWindowMinutes = (provider, model) => {
  const providerName = (provider || '').toLowerCase()
  const modelName = (model || '').toLowerCase()
  if (providerName === 'claude' || providerName === 'codex'
    || (providerName === 'cursor' && /^gpt(?:[-\s]|$)/.test(modelName))) {
    return 30
  }
  if (providerName === 'google'
    || (providerName === 'cursor' && /^(?:claude|opus|sonnet|haiku)(?:[-\s]|$)/.test(modelName))) {
    return 5
  }
  if (providerName === 'cursor' && /^grok(?:[-\s]|$)/.test(modelName)) {
    return 3
  }
  return null
}

const clockLabel = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

const LastInteraction = memo(({ timestamp, provider, model }) => {
  const baseMs = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp)
  const valid = Number.isFinite(baseMs) && baseMs > 0 && baseMs <= 8640000000000000
  const minutes = cacheWindowMinutes(provider, model)
  const timerDuration = Math.max(60, minutes ?? 0) * MINUTE_MS
  const needsTick = valid && Date.now() - baseMs < timerDuration
  const now = useSyncExternalStore(needsTick ? subscribeClock : subscribeStatic, getClockNow)

  if (!valid) return null

  const { dateLabel, fullLabel } = formatInteractionDates(timestamp, baseMs)
  const elapsedMs = Math.max(0, now - baseMs)
  const label = needsTick ? clockLabel(Math.floor(elapsedMs / 1000)) : dateLabel
  const variant = !needsTick ? 'danger'
    : !minutes ? 'neutral'
    : elapsedMs < minutes * MINUTE_MS ? 'success' : 'danger'
  const interaction = needsTick ? `${fullLabel} (${label} ago)` : fullLabel
  const description = minutes && needsTick
    ? `Last chat interaction at ${interaction}. Estimated cache window: ${minutes} minutes.`
    : `Last chat interaction at ${interaction}`

  return (
    <time
      className={`session-row__interaction session-row__interaction--${variant}`}
      dateTime={typeof timestamp === 'number' ? new Date(baseMs).toISOString() : timestamp}
      title={description}
      aria-label={description}
    >
      {label}
    </time>
  )
})

const SessionRow = memo(({
  session,
  outsideWorkspace,
  workspaceName,
  parentName,
  parentWorkspaceId,
  parentWorkspaceName,
  active,
  onSelect,
  onRename,
  onArchive,
  archiveBusy,
  onPin,
  pinBusy,
  subagentCount = 0,
  hasChildren = false,
  collapsed = true,
  onToggleCollapsed,
}) => {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(session.name || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const skipCommit = useRef(false)
  const row = useRef(null)

  useEffect(() => {
    if (active) row.current?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const startEdit = (event) => {
    event.stopPropagation()
    skipCommit.current = false
    setDraft(session.name || '')
    setError('')
    setEditing(true)
  }

  const cancelEdit = (event) => {
    event.preventDefault()
    skipCommit.current = true
    setDraft(session.name || '')
    setError('')
    setEditing(false)
  }

  const commit = async () => {
    if (skipCommit.current) {
      skipCommit.current = false
      return
    }
    const next = draft.trim()
    if (next === (session.name || '')) {
      setEditing(false)
      setError('')
      return
    }
    setBusy(true)
    setError('')
    try {
      await onRename(session.id, next)
      setEditing(false)
    } catch (err) {
      setError(err && err.message ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleArchiveClick = (event) => {
    event.stopPropagation()
    onArchive(session.id, !session.archived)
  }

  const handlePinClick = (event) => {
    event.stopPropagation()
    onPin(session.id, !session.pinned)
  }

  const handleCollapseClick = (event) => {
    event.stopPropagation()
    onToggleCollapsed(session.id)
  }

  const isLive = session.status === 'running' || session.status === 'awaiting_input'
  const statusLabel = (session.status || 'unknown').replaceAll('_', ' ')
  const isSubagent = Boolean(session.parentSessionId) && session.childKind !== 'fork'
  const originId = session.parentSessionId || session.epicJob?.preparationSessionId
  const crossWorkspace = (isSubagent || session.epicJob?.preparationSessionId) && parentWorkspaceId &&
    (outsideWorkspace || parentWorkspaceId !== session.workspaceId)
  const selectSession = () => onSelect(session.id, session.workspaceId)
  const selectParent = event => {
    event.stopPropagation()
    onSelect(originId, parentWorkspaceId, { revealParent: true })
  }
  const countLabel = `${subagentCount} total subagent${subagentCount === 1 ? '' : 's'}`
  const role = session.sidebarPath?.at(-1)?.role
  const councilRole = session.childKind === 'compaction' || session.sidebarSummarizerOf || role === 'summarizer' || role === 'changelog'
    ? 'summarizer'
    : role === 'member' ? 'council-member' : null
  const tokenTotal = session.totals?.tokens?.total ?? 0
  const durationMs = session.totals?.durationMs || 0

  return (
    <DevScope id="hr1a5e8" state={{ session: session.id, active, editing, named: Boolean(session.name), pinned: Boolean(session.pinned) }}>
      <div
        ref={row}
        className={`session-row${crossWorkspace ? ' session-row--cross-workspace' : ''}${councilRole ? ` session-row--${councilRole}` : ''}${active ? ' session-row--active' : ''}${session.archived ? ' session-row--archived' : ''}${session.pinned ? ' session-row--pinned' : ''}`}
        onClick={selectSession}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && e.key === 'Enter') selectSession()
        }}
      >
        <div className="session-row__top">
          {editing ? (
            <DevScope id="f3k8m2q" state={{ busy, error: Boolean(error) }}>
              <form
                className="session-row__name-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  commit()
                }}
                onClick={(event) => event.stopPropagation()}
              >
                <input
                  className="text-input session-row__name-input"
                  value={draft}
                  aria-label="Session name"
                  placeholder="Session name"
                  autoFocus
                  disabled={busy}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') cancelEdit(event)
                  }}
                  onBlur={commit}
                />
              </form>
            </DevScope>
          ) : (
            <div className="session-row__title-wrap">
              {hasChildren && (
                <DevScope id="k8c3n5v" state={{ collapsed }}>
                  <button
                    type="button"
                    className={`session-row__edit-btn session-row__collapse-btn${collapsed ? ' session-row__collapse-btn--collapsed' : ''}`}
                    title={collapsed ? 'Show children' : 'Hide children'}
                    aria-label={collapsed ? 'Show children' : 'Hide children'}
                    aria-expanded={!collapsed}
                    onClick={handleCollapseClick}
                  >
                    <ChevronIcon />
                  </button>
                </DevScope>
              )}
              <DevScope id="q2n6w8r" state={{ pinned: Boolean(session.pinned) }}>
                <button
                  type="button"
                  className={`session-row__edit-btn session-row__pin-btn${session.pinned ? ' session-row__pin-btn--on' : ''}`}
                  title={session.pinned ? 'Unpin session' : 'Pin session'}
                  aria-label={session.pinned ? 'Unpin session' : 'Pin session'}
                  aria-pressed={Boolean(session.pinned)}
                  disabled={pinBusy}
                  onClick={handlePinClick}
                >
                  <PinIcon filled={session.pinned} />
                </button>
              </DevScope>
              <DevScope id="w2s9f4j" state={{ named: Boolean(session.name) }}>
                <ScrollingText
                  animate="hover"
                  className={`session-row__name${session.name ? '' : ' session-row__name--empty'}`}
                  title={session.name || session.id}
                >
                  {sidebarName(session) || (session.childKind === 'compaction' ? 'Chat summarizer' : 'Untitled session')}
                </ScrollingText>
              </DevScope>
              <DevScope id="i5a8p1o">
                <button
                  type="button"
                  className="session-row__edit-btn session-row__rename-btn"
                  title="Rename session"
                  aria-label="Rename session"
                  onClick={startEdit}
                >
                  ✎
                </button>
              </DevScope>
              {(!isSubagent || crossWorkspace) && (
                <DevScope id="p5t1m7k">
                  <button
                    type="button"
                    className={`session-row__edit-btn ${session.archived ? 'session-row__restore-btn' : 'session-row__trash-btn'}`}
                    title={session.archived ? 'Restore session' : 'Archive session'}
                    aria-label={session.archived ? 'Restore session' : 'Archive session'}
                    disabled={archiveBusy}
                    onClick={handleArchiveClick}
                  >
                    {session.archived ? <RestoreIcon /> : <TrashIcon />}
                  </button>
                </DevScope>
              )}
            </div>
          )}
          <DevScope id="l9d2h6e" state={{ status: session.status, live: isLive }}>
            <div className="session-row__top-right">
              {hasChildren && subagentCount > 0 && (
                <Badge size="small" variant="primary" addClassName="session-row__badge" role="img" title={countLabel} aria-label={countLabel}>
                  <Icon d={STATUS_ICONS.subagent} />
                  {subagentCount}
                </Badge>
              )}
              {isLive && <span className="session-row__pulse" aria-hidden="true" />}
              <Badge
                size="small"
                variant={STATUS_VARIANT[session.status] || 'neutral'}
                addClassName="session-row__badge"
                role="img"
                title={statusLabel}
                aria-label={statusLabel}
              >
                <Icon d={STATUS_ICONS[session.status] || STATUS_ICONS.unknown} />
              </Badge>
            </div>
          </DevScope>
        </div>

        {crossWorkspace && (
          <div className="session-row__attachment">
            <span title={session.workspaceId}>Workspace {workspaceName || session.workspaceId}</span>
            <button
              type="button"
              className="session-row__parent"
              title={`Open ${originId} in ${parentWorkspaceName || parentWorkspaceId}`}
              onClick={selectParent}
            >
              {isSubagent ? 'Parent' : 'Epic'} in {parentWorkspaceName || parentWorkspaceId} · {parentName || originId}
            </button>
          </div>
        )}

        <DevScope id="z4n0t7u" state={{ provider: session.provider, model: session.model || '' }}>
          <div className="session-row__info">
            <span className="session-row__identity">
              <span className="session-row__provider">
                {providerLabel(session.provider)}
                {session.model ? ` · ${modelLabel(session.model)}` : ''}
              </span>
              {session.id && (
                <span className="session-row__id" title={session.id}>{session.id}</span>
              )}
            </span>
            <div className="session-row__meta">
              <LastInteraction timestamp={session.lastInteractionAt} provider={session.provider} model={session.model} />
              <span>{formatCompactNumber(tokenTotal)} tok</span>
              <span>{formatDuration(durationMs)}</span>
            </div>
          </div>
        </DevScope>

        {error && (
          <DevScope id="b6y1c9a">
            <p className="hint hint--error" role="alert">{error}</p>
          </DevScope>
        )}
      </div>
    </DevScope>
  )
})

export default SessionRow
