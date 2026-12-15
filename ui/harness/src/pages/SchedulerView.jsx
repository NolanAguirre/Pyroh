import { Button, DevScope } from 'component-library'
import SchedulerJob, { SchedulerTime } from '../components/Scheduler/SchedulerJob'
import useSchedulerJobs from '../components/Scheduler/useSchedulerJobs'
import './SchedulerView.css'

const SchedulerView = ({ onBack }) => {
  const { data, loading, error, refresh } = useSchedulerJobs()
  const jobs = data?.jobs || []
  const enabledCount = jobs.filter((job) => job.enabled).length

  return (
    <DevScope id="scheduler-page" state={{ loading, error }}>
      <div className="scheduler">
        <header className="scheduler__topbar row">
          <Button variant="secondary" size="sm" onClick={onBack} devId="scheduler-back">Back</Button>
          <h1>Scheduler</h1>
          <Button variant="secondary" size="sm" onClick={refresh} disabled={loading} devId="scheduler-refresh">Refresh</Button>
        </header>
        <main className="scheduler__body column">
          {loading && !data && <p role="status">Loading scheduled jobs…</p>}
          {error && (
            <div className="scheduler__failure" role="alert">
              <p>Could not load scheduled jobs. {error}</p>
              {data && <p>Showing results from <SchedulerTime value={new Date(data.receivedAt).toISOString()} />.</p>}
            </div>
          )}
          {data && (
            <>
              <div className="scheduler__summary row">
                <strong>{jobs.length} {jobs.length === 1 ? 'job' : 'jobs'} · {enabledCount} enabled</strong>
                <span>Last check <SchedulerTime value={data.checkedAt} fallback="pending" /></span>
                <span>Checks every {data.pollMinutes} {data.pollMinutes === 1 ? 'minute' : 'minutes'}</span>
              </div>
              {jobs.length === 0 && <p role="status">No scheduled jobs configured on this machine.</p>}
              <div className="scheduler__grid">
                {jobs.map((job) => {
                  return <SchedulerJob key={job.id} job={job} now={data.receivedAt} />
                })}
              </div>
            </>
          )}
        </main>
      </div>
    </DevScope>
  )
}

export default SchedulerView
