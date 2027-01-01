import { CheckboxDisplay, DevScope } from 'component-library'
import { isActiveJob } from '../../common/jobs'
import { modelLabel } from '../../common/modelLabel'
import { providerLabel } from '../../common/providers'
import { runAfterTitle } from './runAfter'

export const eligibleRunAfterSessions = (sessions, sessionId) => (sessions || [])
  .filter((item) => item.id !== sessionId && (isActiveJob(item) || item.status === 'queued'))
  .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || String(a.id).localeCompare(String(b.id)))

const optionLabel = (session) => {
  const queued = session.status === 'queued'
  const name = runAfterTitle(session) || `Untitled session · ${session.id.slice(0, 8)}`
  const detail = [providerLabel(session.provider), modelLabel(session.model)].filter(Boolean).join(' / ')
  return [queued && 'Queued', name, detail].filter(Boolean).join(' · ')
}

const RunAfterControl = ({ sessions, checked, sessionId, onChecked, onSession, disabled = false }) => {
  const unavailable = sessions.length === 0
  const on = checked && !unavailable
  const selected = sessions.some((session) => session.id === sessionId) ? sessionId : ''

  return (
    <DevScope id="r2a8f6q" state={{ checked: on, disabled, sessionId: selected, count: sessions.length }}>
      <div className="composer__run-after">
        <CheckboxDisplay
          id="run-after"
          label="Run after"
          checked={on}
          toggle={() => onChecked(!on)}
          disabled={disabled || unavailable}
          title={unavailable ? 'No running or queued session to wait for' : 'Run this prompt after another session'}
        />
        {on && (
          <select
            className="composer__run-after-select"
            value={selected}
            disabled={disabled}
            required
            aria-required="true"
            aria-label="Session to run after"
            onChange={(event) => onSession(event.target.value)}
          >
            <option value="">Select a session</option>
            {sessions.map((session) => (
              <option key={session.id} value={session.id}>{optionLabel(session)}</option>
            ))}
          </select>
        )}
      </div>
    </DevScope>
  )
}

export default RunAfterControl
