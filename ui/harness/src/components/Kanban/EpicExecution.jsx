import { useKanbanApi } from './api'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from 'component-library'
import api from '../../api'
import { urlWithSelection } from '../../appUrl'
import { splitId } from '../../common/serviceRoutes'
import RunAnalyticsAction from '../RunAnalytics/RunAnalyticsAction'
import { controlEpicExecution, getEpicExecution, listEpicExecutions } from './epicExecutionApi'
import './EpicExecution.css'

const label = value => String(value || 'unknown').replaceAll('_', ' ')
const createdAt = execution => {
  const value = execution.createdAt
  return typeof value === 'number' ? value : Date.parse(value) || 0
}

const safeLink = value => {
  if (!value) return null
  try {
    const url = new URL(value, window.location.href)
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

const Handoff = ({ handoff }) => {
  if (!handoff) return null
  const summary = typeof handoff === 'string' ? handoff : handoff.handoff || handoff.summary
  const unverified = Array.isArray(handoff.unverified) ? handoff.unverified : []
  const criteria = Array.isArray(handoff.criteria) ? handoff.criteria.filter(item => item.verified === false) : []
  return <div className="epic-execution__handoff column">
    {summary && <details><summary>Handoff</summary><p>{summary}</p></details>}
    {(unverified.length > 0 || criteria.length > 0) && <div>
      <strong>Unverified</strong>
      <ul>{unverified.map((item, index) => <li key={index}>{item}</li>)}
        {criteria.map((item, index) => <li key={`criterion-${index}`}>{item.criterion}</li>)}
      </ul>
    </div>}
  </div>
}

const EpicExecution = ({ workspaceId, epicId, boardId, modes, onOpenSession }) => {
  const { client } = useKanbanApi()
  const [choices, setChoices] = useState([])
  const [selectedId, setSelectedId] = useState('')
  const [execution, setExecution] = useState(null)
  const [busy, setBusy] = useState('refresh')
  const [error, setError] = useState('')
  const request = useRef(null)

  const load = useCallback(async (requestedId, knownChoices) => {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy('refresh')
    setError('')
    const owner = splitId(workspaceId).id
    const belongs = item => item?.workspaceId === owner && item.ready?.epicId === epicId && item.ready?.boardId === boardId
    try {
      let options = knownChoices
      if (!options) {
        const { executions } = await listEpicExecutions(workspaceId, controller.signal)
        if (controller.signal.aborted) return
        options = executions.filter(belongs)
          .map(item => ({ id: item.id, time: createdAt(item) }))
          .sort((left, right) => right.time - left.time || right.id.localeCompare(left.id))
        setChoices(options)
      }
      // Only default to the newest execution before a selection has been made.
      const id = requestedId || options[0]?.id
      if (!id) return
      setSelectedId(id)
      setExecution(current => current?.id === id ? current : null)
      if (!options.some(item => item.id === id)) {
        setExecution(null)
        throw new Error('The selected execution is no longer available for this epic.')
      }
      const result = await getEpicExecution(workspaceId, id, controller.signal)
      if (controller.signal.aborted) return
      if (!belongs(result.execution) || result.execution.id !== id) {
        setExecution(null)
        throw new Error('The returned execution does not match the selected epic and execution.')
      }
      setExecution(result.execution)
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.message)
    } finally {
      if (request.current === controller) {
        request.current = null
        setBusy('')
      }
    }
  }, [workspaceId, epicId, boardId])

  useEffect(() => {
    load()
    return () => {
      request.current?.abort()
      request.current = null
    }
  }, [load])

  const control = async action => {
    if (request.current || !execution) return
    const controller = new AbortController()
    request.current = controller
    setBusy(action)
    setError('')
    try {
      const result = await controlEpicExecution(workspaceId, execution.id, action, controller.signal)
      if (!controller.signal.aborted) setExecution(result.execution)
    } catch (failure) {
      if (!controller.signal.aborted) setError(`${failure.message} Refresh to get the current status before trying another control.`)
    } finally {
      if (request.current === controller) {
        request.current = null
        setBusy('')
      }
    }
  }

  const tickets = execution?.plan?.tickets || []
  const jobs = execution?.jobs || {}
  const counts = new Map()
  for (const ticket of tickets) {
    const state = jobs[ticket.id]?.state || 'unknown'
    counts.set(state, (counts.get(state) || 0) + 1)
  }
  const completed = counts.get('completed') || 0
  const remaining = [...counts].filter(([state]) => state !== 'completed')
  const canPause = execution?.state === 'running'
  const canResume = execution?.state === 'paused' && execution.pause?.key !== 'stale'
  const canStop = ['staged', 'running', 'paused', 'blocked'].includes(execution?.state)
  const machine = api.machineOf(workspaceId)

  return <section className="epic-execution card-section column" aria-label="Epic execution" aria-busy={Boolean(busy)}>
    <div className="epic-execution__heading row">
      <h3>Epic execution</h3>
      <div className="epic-execution__actions row">
        {execution && execution.id === selectedId && (
          <RunAnalyticsAction key={selectedId} workspaceId={workspaceId} modes={modes} mode="epic" groupId={selectedId} />
        )}
        <Button type="button" variant="secondary" size="sm" disabled={Boolean(busy)} onClick={() => {
          load(selectedId)
          client.refresh().catch(() => {})
        }} devId="kbexecutionrefresh">{busy === 'refresh' ? 'Refreshing…' : 'Refresh'}</Button>
      </div>
    </div>
    {selectedId && (
      <label className="epic-execution__history column">
        Execution history
        <select value={selectedId} disabled={Boolean(busy)} onChange={event => load(event.target.value, choices)}>
          {!choices.some(item => item.id === selectedId) && <option value={selectedId}>Unavailable · {selectedId}</option>}
          {choices.map(({ id, time }, index) => (
            <option key={id} value={id}>
              {index === 0 && 'Latest · '}{time ? new Date(time).toLocaleString() : 'Unknown date'} · {id}
            </option>
          ))}
        </select>
      </label>
    )}
    {error && <p className="kanban__error" role="alert">{error}{execution && ' Displayed status may be out of date.'}</p>}
    {!execution && !busy && !error && <p>No execution recorded for this epic.</p>}
    {execution && <>
      <div className="epic-execution__heading row" role="status">
        <strong>{label(execution.state)}</strong>
        <span>{completed} of {tickets.length} completed{remaining.map(([state, count]) => ` · ${count} ${label(state)}`)}</span>
      </div>
      {tickets.length > 0 && <progress className="epic-execution__progress" value={completed} max={tickets.length} aria-label="Completed tickets" />}
      {execution.reason && <p>{execution.reason}</p>}
      {execution.pause && <p><strong>Pause ({execution.pause.key}): </strong>{execution.pause.reason}</p>}
      {execution.pause?.key === 'stale' && <p>Preparation changed. This execution cannot resume.</p>}
      {execution.boardError && <p className="kanban__error">Board update: {execution.boardError}</p>}
      {execution.state === 'scope_completed' && <p>The prepared scope is complete. Excluded or external work may remain.</p>}
      <p className="epic-execution__hint">Each handoff lists what was verified. Status updates when you refresh.</p>
      {canStop && <div className="epic-execution__controls column">
        <div className="epic-execution__actions row">
          {canPause && <Button type="button" variant="secondary" size="sm" disabled={Boolean(busy || error)} onClick={() => control('pause')} devId="kbexecutionpause">{busy === 'pause' ? 'Pausing…' : 'Pause'}</Button>}
          {canResume && <Button type="button" variant="secondary" size="sm" disabled={Boolean(busy || error)} onClick={() => control('resume')} devId="kbexecutionresume">{busy === 'resume' ? 'Resuming…' : 'Resume'}</Button>}
          <Button type="button" variant="danger" size="sm" disabled={Boolean(busy || error)} onClick={() => control('stop')} devId="kbexecutionstop">{busy === 'stop' ? 'Stopping…' : 'Stop'}</Button>
        </div>
        <p className="epic-execution__hint">Pause stops new work while active tickets may finish. Stop cancels active ticket sessions and this execution.</p>
      </div>}
      {tickets.length > 0 && <details className="epic-execution__details">
      <summary>Ticket status and handoffs ({tickets.length})</summary>
      <ul className="epic-execution__jobs column">
        {tickets.map(ticket => {
          const job = jobs[ticket.id]
          return <li key={ticket.id} className="epic-execution__job card-section column">
            <div className="epic-execution__heading row"><strong>{ticket.title || ticket.id}</strong><span>{label(job?.state)}</span></div>
            <p className="epic-execution__hint">{ticket.external ? 'External · ' : ''}{label(ticket.disposition)}</p>
            {job?.reason && <p>{job.reason}</p>}
            <Handoff handoff={job?.handoff} />
            {(job?.attempts || []).map(attempt => {
              const sessionId = attempt.sessionId && machine && !api.machineOf(attempt.sessionId) ? `${attempt.sessionId}@${machine}` : attempt.sessionId
              const href = sessionId ? urlWithSelection(new URL(window.location.href), workspaceId, sessionId, null, null, null).href : safeLink(attempt.transcriptLink)
              return <div key={attempt.number} className="epic-execution__attempt column">
                <div className="epic-execution__actions row">
                  <span>Attempt {attempt.number}</span>
                  {href && <a href={href} onClick={event => {
                    if (!sessionId || !onOpenSession || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                    event.preventDefault()
                    onOpenSession(workspaceId, sessionId)
                  }}>{sessionId ? 'Open ticket session' : 'Open transcript'}</a>}
                  {attempt.runId && <span className="epic-execution__hint">Run {attempt.runId}</span>}
                </div>
                {attempt.reason && <p>{attempt.reason}</p>}
                <Handoff handoff={attempt.handoff} />
              </div>
            })}
          </li>
        })}
      </ul>
      </details>}
    </>}
  </section>
}

export default EpicExecution
