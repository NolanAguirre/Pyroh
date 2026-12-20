import { createContext, useContext, useState } from 'react'
import { Button, Card, CardHeader } from 'component-library'
import { splitId } from '../../common/serviceRoutes'
import { sessionLink } from './sessionLink'
import { duration, shortUsage, TokenCounts, Usage } from './Usage'

const Navigation = createContext(null)

const warningText = warning => {
  if (warning?.message) return warning.message
  if (warning?.code === 'report_denied') return 'Access denied'
  return warning?.code?.replaceAll('_', ' ') || 'Report unavailable'
}

const SessionLinks = ({ sessionId, runId }) => {
  const { workspaceId } = useContext(Navigation)
  return (
    <span className="run-analytics__row">
      <a href={sessionLink(workspaceId, sessionId)} target="_blank" rel="noopener noreferrer">
        Session {sessionId}
      </a>
      {runId && (
        <a href={sessionLink(workspaceId, sessionId, runId)} target="_blank" rel="noopener noreferrer">
          Turn {runId}
        </a>
      )}
    </span>
  )
}

const Source = ({ source }) => {
  const { onOpen } = useContext(Navigation)
  const { target, kind, role, runId } = source
  if (target) {
    return (
      <li>
        <strong>{[kind, role, source.phase].filter(Boolean).join(' · ')}</strong>
        {target.type === 'session' ? (
          <SessionLinks sessionId={target.id} runId={runId} />
        ) : (
          <Button
            type="button" size="sm" variant="ghost"
            onClick={event => onOpen(event, { mode: target.type, groupId: target.id })}
          >
            Open {target.type} report · {target.id}
          </Button>
        )}
      </li>
    )
  }

  const roles = source.roles.length ? source.roles.join(', ') : role
  return (
    <li>
      <strong>{[kind, roles, source.mode, source.status, source.workflow && 'workflow'].filter(Boolean).join(' · ')}</strong>
      <SessionLinks sessionId={source.sessionId} runId={runId} />
      <p className="run-analytics__muted">
        {source.provider || 'Unknown provider'} / {modelLabel(source.model) || 'Unknown model'} · {duration(source.durationMs)}
        {' · '}{source.coverage} usage · {source.freshness} facts
      </p>
      {source.continuationOf && <p>Continuation of {source.continuationOf}</p>}
      <TokenCounts values={source.usage} />
    </li>
  )
}

const Sources = ({ sources }) => {
  const [open, setOpen] = useState(false)
  return (
    <details className="run-analytics__details" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Sources ({sources.length})</summary>
      {open && (
        <>
          <p className="run-analytics__muted">Session inspectors and turns open in a new tab.</p>
          <ul className="run-analytics__sources">
            {sources.map((source, index) => (
              <Source key={source.key || `${source.sessionId}:${source.runId}:${index}`} source={source} />
            ))}
          </ul>
        </>
      )}
    </details>
  )
}

const Branch = ({ node, nested = false }) => {
  const [open, setOpen] = useState(false)
  return (
    <Card>
      <CardHeader open={open} onToggle={() => setOpen(value => !value)}>
        <span className="run-analytics__branch">
          <strong>{node.label}</strong>
          <span className="run-analytics__muted">
            {node.outcome && `${node.outcome} · `}{shortUsage(node.usage.combined)}
            {node.partial && <span className="run-analytics__warning"> · Partial</span>}
          </span>
        </span>
      </CardHeader>
      {open && (
        <div className="run-analytics__body">
          <ReportContent node={node} nested={nested} />
        </div>
      )}
    </Card>
  )
}

const Inclusion = ({ inclusion }) => {
  const { workspaceId } = useContext(Navigation)
  const { report, warning } = inclusion
  if (!report || report.version !== 1 || report.workspaceId !== splitId(workspaceId).id) {
    return <p className="run-analytics__warning">Nested report unavailable · {warningText(warning)}</p>
  }
  return <Branch node={report} nested />
}

const ReportContent = ({ node, root = false, nested = false }) => {
  const { onOpen } = useContext(Navigation)
  const { sections, rows, reports, metrics, sources, warnings, usage } = node
  const hasBranches = sections.length + rows.length + reports.length > 0
  const branchTurns = [...sections, ...rows, ...reports.map(item => item.report)]
    .reduce((sum, child) => sum + (child?.usage?.combined?.turns || 0), 0)
  const ownTurns = sources.filter(source => !source.target).length
  const overlap = branchTurns + ownTurns > usage.combined.turns

  return (
    <div className="run-analytics__column">
      {root && <h3>{node.label}</h3>}
      {nested && (
        <div className="run-analytics__row">
          <Button type="button" variant="secondary" size="sm" onClick={event => onOpen(event, node)}>
            Open standalone report
          </Button>
          <span className="run-analytics__muted">{node.mode} · {node.groupId}</span>
        </div>
      )}
      <Usage usage={usage} outcome={node.outcome} partial={node.partial} root={root} />
      {overlap ? (
        <p className="run-analytics__notice">
          These subtotals overlap. A turn shared across sections counts once in the total for its session and turn ID.
        </p>
      ) : root && hasBranches && (
        <p className="run-analytics__muted">Totals count distinct sessions and turns. Shared work can appear in several subtotals.</p>
      )}
      {metrics.length > 0 && (
        <dl className="run-analytics__grid run-analytics__grid--metrics">
          {metrics.map(metric => (
            <div key={metric.key}>
              <dt>{metric.label}</dt>
              <dd>{metric.value.toLocaleString(undefined, { maximumSignificantDigits: 15 })} {metric.unit}</dd>
            </div>
          ))}
        </dl>
      )}
      {node.detail && <p className="run-analytics__detail" tabIndex={0}>{node.detail}</p>}
      {warnings.length > 0 && (
        <details className="run-analytics__details">
          <summary>Coverage notes ({warnings.length})</summary>
          <ul>
            {warnings.map((warning, index) => (
              <li key={index}>{[warningText(warning), warning.sessionId, warning.runId].filter(Boolean).join(' · ')}</li>
            ))}
          </ul>
        </details>
      )}
      {sources.length > 0 && <Sources sources={sources} />}
      {!hasBranches && !sources.length && !usage.combined.turns && <p className="run-analytics__muted">No contributing turns recorded.</p>}
      {sections.map(section => <Branch key={section.key} node={section} />)}
      {rows.map(row => <Branch key={row.key} node={row} />)}
      {reports.map((item, index) => (
        <Inclusion key={`${item.report?.mode}:${item.report?.groupId}:${index}`} inclusion={item} />
      ))}
    </div>
  )
}

const Report = ({ report, workspaceId, onOpen }) => {
  return (
    <Navigation.Provider value={{ workspaceId, onOpen }}>
      <ReportContent node={report} root />
    </Navigation.Provider>
  )
}

export default Report
import { modelLabel } from '../../common/modelLabel'
