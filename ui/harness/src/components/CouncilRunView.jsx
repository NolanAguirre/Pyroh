import { Button, DevScope } from 'component-library'
import api from '../api'
import { councilStage } from '../common/councilFormat'
import { splitId, tagId } from '../common/serviceRoutes'
import { statusLabel } from '../common/visionModeFormat'
import CouncilResult from './CouncilResult'
import CouncilHistory from './CouncilHistory'
import { getRunReference } from './RunReference'
import useRunDetails from './useRunDetails'

const CouncilCycles = ({ visionId, councilId, onOpenCouncil }) => {
  const { run, error } = useRunDetails(api.getVisionModeRun, visionId)
  const cycles = run?.cycles?.filter(cycle => cycle.council?.runId) || []
  const current = cycles.find(cycle => cycle.council.runId === councilId)

  return (
    <>
      {error && <p className="hint hint--error" role="alert">Could not load Vision cycles. {error} Retrying.</p>}
      {current && (
        <label className="field">
          <span className="field__label">Vision cycles</span>
          <select className="council__input" value={councilId} onChange={event => onOpenCouncil(splitId(event.target.value).id)}>
            {cycles.map(cycle => (
              <option key={cycle.council.runId} value={cycle.council.runId}>
                Cycle {cycle.number}{cycle.attempt > 1 && ` · attempt ${cycle.attempt}`} · {statusLabel(cycle.council.status)}
                {cycle.council.status === 'running' && cycle.council.phase && ` · ${councilStage(cycle.council.phase)}`}
                {cycle.council.title && ` · ${cycle.council.title}`}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  )
}

const CouncilRunView = ({ councilId, workspaceId, sessions, onOpenCouncil, onNewCouncil, onOpenSession, onClose }) => {
  const { machine } = splitId(workspaceId)
  const runId = tagId(councilId, machine)
  const { run, error, refreshRun } = useRunDetails(api.getCouncilRun, runId)
  const paths = run?.sidebarPaths ?? sessions.flatMap(session =>
    session.workspaceId === workspaceId ? session.sidebarPaths || [session.sidebarPath || []] : [])
  const pathVisionId = paths.find(path => path.some(entry => entry.kind === 'vision') &&
    path.some(entry => entry.kind === 'council' && entry.id === councilId))
    ?.find(entry => entry.kind === 'vision')?.id
  const visionId = pathVisionId || (run?.vision && run.cycleKey?.split(':')[0])
  const available = run && run.workspaceId === workspaceId

  return (
    <DevScope id="j3khq92" state={{ council: councilId, workspace: workspaceId }}>
      <section className="council council--run column" aria-label="Council details">
        <div className="council__row row">
          <h1 title={getRunReference('council', councilId) ?? councilId}>Council {councilId.slice(0, 8)}</h1>
          <div className="row">
            {onNewCouncil && <Button size="sm" variant="primary" onClick={onNewCouncil} devId="v8t4cm2">New council</Button>}
            <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
          </div>
        </div>
        <div className="council__content column">
          {error && <p className="hint hint--error" role="alert">Could not load council. {error} Retrying.</p>}
          {!run && !error && <p className="hint" role="status">Loading council…</p>}
          {run && !available && <p className="hint hint--error" role="alert">This council belongs to another workspace.</p>}
          {available && visionId && <CouncilCycles visionId={tagId(visionId, machine)} councilId={runId} onOpenCouncil={onOpenCouncil} />}
          {available && <CouncilHistory workspaceId={workspaceId} />}
          {available && <CouncilResult workspaceId={workspaceId} run={run} onOpenSession={onOpenSession} onRefresh={refreshRun} />}
        </div>
      </section>
    </DevScope>
  )
}

export default CouncilRunView
