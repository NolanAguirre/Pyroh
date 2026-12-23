import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Badge, Button, DevScope, ScrollingText } from 'component-library'
import { isActiveJob } from '../common/jobs'
import { modelLabel } from '../common/modelLabel'
import SessionListProgress from '../common/SessionListProgress'

const STATUS_VARIANT = {
  idle: 'neutral',
  running: 'info',
  awaiting_input: 'warning',
  paused: 'warning',
  disconnected: 'danger',
  stopped: 'neutral',
  finished: 'success',
  error: 'danger',
  queued: 'success',
  subagent: 'primary',
}

const JobRow = memo(({ job, workspaceName, active, onSelect }) => {
  const isRunning = job.status === 'running' || job.status === 'awaiting_input'
  const label = job.name || (job.model ? `${job.provider} · ${modelLabel(job.model)}` : job.provider)
  return (
    <DevScope id="hr6w1n4" state={{ session: job.id, active }}>
      <button
        type="button"
        className={`session-row session-row--job${active ? ' session-row--active' : ''}`}
        onClick={() => onSelect(job)}
      >
        <div className="session-row__top">
          <div className="session-row__job-info">
            <ScrollingText className="session-row__provider" title={label}>
              {label}
            </ScrollingText>
            {workspaceName && (
              <span className="session-row__ws-tag">{workspaceName}</span>
            )}
          </div>
          <Badge
            size="small"
            variant={STATUS_VARIANT[job.status] || 'neutral'}
            dot
            addClassName={`session-row__status-dot${isRunning ? ' session-row__status-dot--live' : ''}`}
            title={job.status}
            aria-label={job.status}
          />
        </div>
      </button>
    </DevScope>
  )
})

const RunningJobsNav = ({
  devId,
  jobs = [],
  jobsStatus = 'ready',
  workspaces = [],
  activeId,
  onSelect,
  collapsed: collapsedProp,
  onCollapsedChange,
  terminal,
}) => {
  const [collapsedState, setCollapsedState] = useState(false)
  const collapsed = collapsedProp ?? collapsedState
  const setCollapsed = (value) => {
    if (collapsedProp == null) setCollapsedState(value)
    if (onCollapsedChange) onCollapsedChange(value)
  }
  const [filterActiveOnly, setFilterActiveOnly] = useState(false)
  const selectRef = useRef(onSelect)
  useLayoutEffect(() => { selectRef.current = onSelect }, [onSelect])
  const selectJob = useCallback(job => selectRef.current(job), [])
  const loading = jobsStatus === 'loading'
  const countsAvailable = jobsStatus === 'ready' || jobs.length > 0
  const nameById = Object.fromEntries(workspaces.map((item) => [item.id, item.name]))

  const visibleJobs = jobs.filter((job) => job.workspaceId !== 'w_system')
  const activeJobs = visibleJobs.filter(isActiveJob)
  const displayedJobs = filterActiveOnly ? activeJobs : visibleJobs

  if (collapsed) {
    return (
      <DevScope id={devId} state={{ count: visibleJobs.length, collapsed: true }}>
        <aside className="jobs-nav jobs-nav--collapsed">
          <DevScope id="sec5v5m" state={{ count: visibleJobs.length, running: activeJobs.length > 0 }}>
            <button
              type="button"
              className="jobs-nav__collapsed-btn"
              onClick={() => setCollapsed(false)}
              title="Expand Jobs panel"
            >
              <span className="jobs-nav__collapsed-text">Jobs</span>
              {countsAvailable && <Badge size="small" variant={activeJobs.length > 0 ? 'info' : 'neutral'} count={activeJobs.length || visibleJobs.length} showZero />}
            </button>
          </DevScope>
        </aside>
      </DevScope>
    )
  }

  return (
    <DevScope id={devId} state={{ count: visibleJobs.length, session: activeId, collapsed: false }}>
      <aside className="jobs-nav">
        <DevScope id="a541bhg" state={{ active: filterActiveOnly }}>
          <div className="jobs-nav__filter-bar">
            <DevScope id="rjd0q3g" state={{ selected: !filterActiveOnly, count: visibleJobs.length }}>
              <button
                type="button"
                className={`jobs-nav__tab${!filterActiveOnly ? ' jobs-nav__tab--active' : ''}`}
                onClick={() => setFilterActiveOnly(false)}
              >
                All{countsAvailable && ` (${visibleJobs.length})`}
              </button>
            </DevScope>
            <DevScope id="ugtnyfv" state={{ selected: filterActiveOnly, count: activeJobs.length }}>
              <button
                type="button"
                className={`jobs-nav__tab${filterActiveOnly ? ' jobs-nav__tab--active' : ''}`}
                onClick={() => setFilterActiveOnly(true)}
              >
                Active{countsAvailable && ` (${activeJobs.length})`}
              </button>
            </DevScope>
            <div className="jobs-nav__header-actions">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setCollapsed(true)}
                devId="b1f6n8q"
                title="Collapse panel"
              >
                →
              </Button>
            </div>
          </div>
        </DevScope>

        <DevScope id="8gz83r1" state={{ count: displayedJobs.length, active: filterActiveOnly }}>
          <div className="jobs-nav__list" aria-busy={loading}>
            {loading && <SessionListProgress label="Loading jobs" />}
            {jobsStatus === 'failed' && (
              <p className="hint hint--error" role="status">Could not refresh jobs. Retrying…</p>
            )}
            {jobsStatus === 'ready' && displayedJobs.length === 0 && (
              <DevScope id="hr9q4t0">
                <div className="jobs-nav__empty">
                  <p className="hint">{filterActiveOnly ? 'No active background jobs.' : 'No recent jobs.'}</p>
                </div>
              </DevScope>
            )}
            {displayedJobs.map((job) => (
              <JobRow
                key={job.id}
                job={job}
                workspaceName={nameById[job.workspaceId] || job.cwd}
                active={job.id === activeId}
                onSelect={selectJob}
              />
            ))}
          </div>
        </DevScope>
        {terminal && <div className="jobs-nav__terminal">{terminal}</div>}
      </aside>
    </DevScope>
  )
}

export default RunningJobsNav
