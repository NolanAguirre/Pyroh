import { Button, Card, CardHeader } from 'component-library'
import { SchedulerTime } from '../Scheduler/SchedulerJob'

const WatchCard = ({ watch, open, toggle, busy, error }) => {
  const { name, path, program, args, cwd, enabled, running, lastExitCode, lastError, lastRunAt } = watch
  const title = name || path.split('/').pop() || path
  const failed = lastError || (lastExitCode != null && lastExitCode !== 0)
  const tone = running ? 'running' : failed ? 'failed' : lastExitCode === 0 ? 'succeeded' : 'idle'
  const status = running ? 'Running' : failed ? 'Failed' : lastExitCode === 0 ? 'Succeeded' : lastRunAt ? 'Exit unknown' : 'Never run'

  return (
    <article className="file-watcher__watch" aria-label={title}>
      <Card>
        <CardHeader>
          <div className="file-watcher__heading row">
            <h2>{title}</h2>
            <span className={`file-watcher__badge${enabled ? ' file-watcher__badge--enabled' : ''}`}>{enabled ? 'Enabled' : 'Disabled'}</span>
          </div>
        </CardHeader>
        <div className="file-watcher__details card-section column">
          <dl className="file-watcher__fields">
            <dt>File</dt>
            <dd><code>{path}</code></dd>
            <dt>Program</dt>
            <dd><code>{program}</code></dd>
            {args?.length > 0 && (
              <>
                <dt>Arguments</dt>
                <dd className="file-watcher__args row">
                  {args.map((arg, index) => <code key={index}>{JSON.stringify(arg)}</code>)}
                </dd>
              </>
            )}
            <dt>Directory</dt>
            <dd><code>{cwd || path.slice(0, path.lastIndexOf('/')) || '/'}</code></dd>
            <dt>Debounce</dt>
            <dd>{watch.debounceMs} ms</dd>
          </dl>
          <div className="file-watcher__run row">
            <strong className={`file-watcher__status file-watcher__status--${tone}`}>{status}</strong>
            {!running && lastExitCode != null && <span>Exit {lastExitCode}</span>}
            {lastRunAt && <SchedulerTime value={lastRunAt} />}
          </div>
          {lastError && <p className="file-watcher__error">{lastError}</p>}
          <div className="row">
            <Button size="sm" variant="secondary" onClick={() => open('grep')}>Grep file</Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => open('edit')}>Edit</Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={toggle}>{enabled ? 'Disable' : 'Enable'}</Button>
            <Button size="sm" variant="ghost" addClassName="file-watcher__delete" disabled={busy} onClick={() => open('delete')}>Delete</Button>
          </div>
          {error && <p className="file-watcher__error" role="alert">{error}</p>}
        </div>
      </Card>
    </article>
  )
}

export default WatchCard
