import { useState } from 'react'
import { Button, DevScope } from 'component-library'
import { councilStage } from '../common/councilFormat'
import { asText, cycleProgress, formatTime, hasText, statusLabel, targetLabel } from '../common/visionModeFormat'
import useRegistry from '../useRegistry'
import RunAnalyticsAction from './RunAnalytics/RunAnalyticsAction'
import RunReference from './RunReference'
import RunRecovery from './RunRecovery'
import VisionModeCycle from './VisionModeCycle'

const ANSWER_LIMIT = 20000

const VisionModeRun = ({ devId, run, busy, blocked, onStop, onAnswer, onOpenSession, onRefresh, onBusyChange }) => {
  const { modes } = useRegistry(run.workspaceId)
  const [answer, setAnswer] = useState('')
  const awaiting = run.status === 'awaiting_user'
  const active = run.status === 'running' || awaiting
  const { stopReason } = run
  const visionComplete = stopReason?.code === 'vision_complete'
  const stopLabel = visionComplete ? 'Vision complete'
    : stopReason?.code === 'changelog_failed' ? 'Changelog summary failed' : 'Stopping reason'
  const questions = (run.questions || []).filter(item => item && ((item.questions || []).length || hasText(item.reason)))
  const userInput = run.userInput || []
  // Stable keys from the original order, then newest first.
  const cycles = (run.cycles || [])
    .map((cycle, index) => ({ cycle, key: cycle.key || `${cycle.number}-${cycle.attempt}-${index}` }))
    .reverse()
  const council = cycles[0]?.cycle.council
  const send = async () => {
    if (await onAnswer(answer)) setAnswer('')
  }

  return (
    <DevScope id={devId} state={{ run: run.id, status: run.status, phase: run.phase || undefined, cycle: run.cycle }}>
      <section className="vision-mode__result card-section column">
        <div className="vision-mode__row row">
          <h2>{statusLabel(run.status)}</h2>
          <RunAnalyticsAction workspaceId={run.workspaceId} modes={modes} mode="vision" groupId={run.id} />
          {active && <Button disabled={busy} onClick={onStop} devId="a8f2lmi">Stop Vision mode</Button>}
        </div>
        <p className="vision-mode__progress">
          Cycle {cycleProgress(run)} · {run.phase ? statusLabel(run.phase) : 'No active phase'}
          {active && council?.status === 'running' && council.phase && ` · ${councilStage(council.phase)}`}
        </p>
        <p className="hint">
          Run <RunReference kind="vision" id={run.id} /> · started {formatTime(run.createdAt)}{run.endedAt ? ` · ended ${formatTime(run.endedAt)}` : ''}
          {run.implementer ? ` · implementer ${targetLabel(run.implementer)}` : ''}
        </p>
        {stopReason && !(awaiting && !questions.length) && (
          <p role="status">{stopLabel}{stopReason.message && ` · ${stopReason.message}`} ({stopReason.code})</p>
        )}
        {!active && hasText(run.reason) && run.reason !== stopReason?.message && (
          <p className="vision-mode__text" role="status">{asText(run.reason)}</p>
        )}
        {blocked && (run.recovery || awaiting) && (
          <p className="hint" role="status">Another Vision run is active in this workspace. Wait for it to finish or stop it before resuming this run.</p>
        )}
        {run.recovery && (
          <RunRecovery key={run.recovery.token} run={run} vision busy={busy || blocked} onRefresh={onRefresh} onBusyChange={onBusyChange} />
        )}
        {awaiting && (
          <DevScope id="k0s5ewp" state={{ members: questions.length }}>
            <section className="vision-mode__questions column" aria-label="Questions for you">
              <h3>Vision mode is waiting for your answer</h3>
              {questions.length ? questions.map((item, index) => (
                <div key={`${item.memberId}-${index}`} className="vision-mode__entry">
                  <strong>{item.memberId}</strong>
                  <ul className="vision-mode__list">
                    {(item.questions || []).map((question, position) => <li key={position}>{asText(question)}</li>)}
                  </ul>
                  {hasText(item.reason) && <p className="hint">Reason: {asText(item.reason)}</p>}
                </div>
              )) : (
                <p role="status">{stopReason?.message || 'The run needs your direction before it can continue.'}{stopReason?.code ? ` (${stopReason.code})` : ''}</p>
              )}
              <label className="field">
                <span className="field__label">Your answer</span>
                <textarea className="vision-mode__input vision-mode__answer" value={answer} maxLength={ANSWER_LIMIT} disabled={busy}
                  onChange={event => setAnswer(event.target.value)} />
              </label>
              <div className="vision-mode__row row">
                <Button variant="primary" disabled={busy || blocked || !answer.trim()} onClick={send} devId="t3g9cvj">Send answers and resume</Button>
              </div>
            </section>
          </DevScope>
        )}
        {userInput.length > 0 && (
          <details>
            <summary>Previous answers ({userInput.length})</summary>
            {userInput.map((item, index) => (
              <div key={index} className="vision-mode__entry">
                <strong>Cycle {item.cycle} · {formatTime(item.at)}</strong>
                <pre className="vision-mode__text">{asText(item.answer)}</pre>
              </div>
            ))}
          </details>
        )}
        <h3>Cycles</h3>
        {!cycles.length && <p className="hint">No cycle has started yet.</p>}
        {cycles.map(({ cycle, key }, index) => (
          <VisionModeCycle key={key} devId="n7q1xdu" cycle={cycle} open={index === 0} active={active && index === 0}
            visionComplete={visionComplete && index === 0} workspaceId={run.workspaceId} onOpenSession={onOpenSession} />
        ))}
      </section>
    </DevScope>
  )
}

export default VisionModeRun
