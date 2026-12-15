import { Card, CardHeader } from 'component-library'

const dateFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  timeZoneName: 'short',
})

export const SchedulerTime = ({ value, fallback = 'Not reported' }) => {
  if (!value) return <span>{fallback}</span>
  return <time dateTime={value}>{dateFormat.format(new Date(value))}</time>
}

const runLabels = {
  running: 'Running',
  succeeded: 'Succeeded',
  failed: 'Failed',
  interrupted: 'Interrupted',
}

const SchedulerJob = ({ job, now }) => {
  const { enabled, lastRun, nextRunAt } = job
  const due = enabled && nextRunAt && Date.parse(nextRunAt) <= now
  const failed = lastRun?.status === 'failed' || lastRun?.status === 'interrupted'

  return (
    <article className="scheduler__job" aria-label={job.name}>
      <Card>
        <CardHeader>
          <div className="scheduler__heading row">
            <h2>{job.name}</h2>
            <span className={`scheduler__badge scheduler__badge--${enabled ? 'enabled' : 'disabled'}`}>
              {enabled ? 'Enabled' : 'Disabled'}
            </span>
          </div>
        </CardHeader>
        <div className="scheduler__details card-section column">
          {job.description && <p>{job.description}</p>}
          {!enabled && job.disabledReason && <p className="scheduler__warning">{job.disabledReason}</p>}
          <dl className="scheduler__fields scheduler__fields--schedule">
            <dt>Schedule</dt>
            <dd>{job.schedule}</dd>
            <dt>Next run</dt>
            <dd>
              <SchedulerTime value={nextRunAt} fallback="Not scheduled" />
              {due && <span className="scheduler__warning"> · Due at next check</span>}
            </dd>
            <dt>Command</dt>
            <dd><code className="scheduler__command">{job.command}</code></dd>
          </dl>
          <dl className="scheduler__fields scheduler__run">
            <dt>Last run</dt>
            <dd>
              {lastRun
                ? <strong className={`scheduler__status scheduler__status--${lastRun.status}`}>{runLabels[lastRun.status]}</strong>
                : 'Never run'}
            </dd>
            {lastRun && (
              <>
                <dt>Scheduled</dt>
                <dd><SchedulerTime value={lastRun.scheduledAt} /></dd>
                <dt>Started</dt>
                <dd><SchedulerTime value={lastRun.startedAt} /></dd>
                <dt>Finished</dt>
                <dd><SchedulerTime value={lastRun.finishedAt} fallback={lastRun.status === 'running' ? 'In progress' : 'Not reported'} /></dd>
              </>
            )}
          </dl>
          {(failed || lastRun?.error) && (
            <div className="scheduler__failure">
              <strong>Last run error</strong>
              <p>{lastRun.error || 'No error details reported.'}</p>
            </div>
          )}
        </div>
      </Card>
    </article>
  )
}

export default SchedulerJob
