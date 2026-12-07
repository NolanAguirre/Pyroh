import { Button, DevScope } from 'component-library'

const modeLabel = (mode) => mode.sendLabel || mode.label || mode.id

// One button per mode mounted on Kanban epics. The board starts the session.
const EpicModeActions = ({ devId, card, childCount = 0, modes = [], busy, onRun }) => {
  if (!card?.epic || card.archivedAt || !(childCount > 0) || !modes.length) return null
  return (
    <DevScope id={devId} state={{ card: card.id }}>
      <span className="kanban__epic-actions">
        {modes.map((mode) => (
          <DevScope key={mode.id} id="1c3s8z1" state={{ mode: mode.id }}>
            <Button type="button" variant="secondary" size="sm" disabled={busy} title={mode.hint || undefined} aria-label={`${modeLabel(mode)}: ${card.title}`} onClick={() => onRun(card, mode)}>{modeLabel(mode)}</Button>
          </DevScope>
        ))}
      </span>
    </DevScope>
  )
}

// Shown after a mode has started, with a way into its session.
export const EpicRunNotice = ({ devId, run, onOpenSession }) => {
  if (!run) return null
  return (
    <DevScope id={devId} state={{ card: run.cardId, session: run.sessionId }}>
      <div className="kanban__epic-notice" role="status">
        <span>{run.label} started for {run.title}.</span>
        {onOpenSession && <Button type="button" variant="secondary" size="sm" onClick={() => onOpenSession(run.workspaceId, run.sessionId)} devId="9rnswtk">Open session</Button>}
      </div>
    </DevScope>
  )
}

export default EpicModeActions
