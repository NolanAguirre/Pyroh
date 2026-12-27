import { Button, Card, CardHeader } from 'component-library'
import CopyButton from '../common/CopyButton'
import useWorkspaceDeployments from '../components/useWorkspaceDeployments'
import './DeploymentsView.css'

const DeploymentTime = ({ value }) => {
  if (!value) return <span>Unknown</span>
  return <time dateTime={value} title={value}>{new Date(value).toLocaleString(undefined, { timeZoneName: 'short' })}</time>
}

const Deployment = ({ deployment }) => {
  const { service, remote, commit, dirty, deployedAt, capturedAt, reason } = deployment
  return (
    <Card className="deployments__card">
      <CardHeader><h2>{service}</h2></CardHeader>
      <div className="deployments__details card-section column">
        <dl className="deployments__fields column">
          <div><dt>Remote</dt><dd>{remote}</dd></div>
          <div>
            <dt>Deployed commit</dt>
            <dd className="deployments__commit row">
              {commit ? (
                <>
                  <code>{commit}</code>
                  <CopyButton text={commit} label={`Copy deployed commit for ${service} on ${remote}`} className="deployments__copy" />
                </>
              ) : <span>Unknown — no commit recorded</span>}
            </dd>
          </div>
          <div>
            <dt>Working tree at capture</dt>
            <dd className={dirty === true ? 'deployments__dirty' : undefined}>
              {dirty === true ? 'Dirty — includes uncommitted changes' : dirty === false ? 'Clean' : 'Unknown'}
            </dd>
          </div>
          <div><dt>Deployed</dt><dd><DeploymentTime value={deployedAt} /></dd></div>
          <div><dt>Captured</dt><dd><DeploymentTime value={capturedAt} /></dd></div>
        </dl>
        {reason && <p className="deployments__muted">{reason}</p>}
      </div>
    </Card>
  )
}

const DeploymentsView = ({ workspace, onBack }) => {
  const { data, loading, error, refresh } = useWorkspaceDeployments(workspace?.id)
  return (
    <section className="deployments" aria-label="Workspace deployments">
      <header className="deployments__topbar row">
        <Button variant="secondary" size="sm" onClick={onBack} devId="deployments-back">Back</Button>
        <div className="deployments__heading"><h1>Deployments</h1><p className="deployments__muted">{workspace?.name || 'No workspace selected'}</p></div>
        <Button variant="secondary" size="sm" disabled={!workspace || loading} onClick={refresh} devId="deployments-refresh">Refresh</Button>
      </header>
      <div className="deployments__body column" aria-busy={loading}>
        <p className="deployments__muted">Latest recorded successful deployment for each service and remote. Records reflect deployment time and are not live remote status.</p>
        {!workspace && <p role="status">Select a workspace to view its deployments.</p>}
        {loading && <p role="status">Loading deployments…</p>}
        {error && <p className="deployments__error" role="alert">Deployments unavailable: {error}. Use Refresh to try again.</p>}
        {data && !data.deployments.length && (
          <div className="deployments__empty column" role="status">
            <h2>No recorded deployments</h2>
            <p>{data.status === 'missing' ? 'This workspace has no deployment metadata yet.' : 'This workspace has no saved deployment records.'} A tracked deployment must record its result before it can appear here.</p>
          </div>
        )}
        {data && data.deployments.length > 0 && (
          <div className="deployments__grid">
            {data.deployments.map((deployment, index) => {
              return <Deployment key={`${deployment.service}-${deployment.remote}-${index}`} deployment={deployment} />
            })}
          </div>
        )}
      </div>
    </section>
  )
}

export default DeploymentsView
