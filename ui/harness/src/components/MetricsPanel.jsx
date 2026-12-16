import { useState } from 'react'
import { Card, CardHeader, CardSection, CardRow, CardLabel, DevScope, ProgressBar, Timeline } from 'component-library'
import { formatNumber, formatDuration, formatCompactNumber } from '../format'
import { ioText, ioDetail } from './Analytics/format'

const TokenRatio = ({ tokens }) => {
  const inputPerOutput = tokens.output > 0 ? Math.round((tokens.input || 0) / tokens.output * 100) / 100 : null
  return <div className="metrics__stat-val" title={ioDetail(tokens)}>{ioText({ inputPerOutput })}</div>
}

const TokenBar = ({ label, value, total }) => (
  <DevScope id="hr9z4m1" state={{ label }}>
    <ProgressBar
      label={`${label} · ${formatNumber(value)}`}
      value={value}
      max={total || 1}
      status="done"
      addClassName="metric-bar"
    />
  </DevScope>
)

const MetricsPanel = ({ devId, session, runs, childSessions = [] }) => {
  const [selectedId, setSelectedId] = useState(null)
  const tokens = session?.totals?.tokens || {}
  const total = tokens.total || 0
  const cacheRead = tokens.cacheRead || 0
  const cacheWrite = tokens.cacheWrite || 0
  const freshInput = Math.max(0, (tokens.input || 0) - cacheRead)
  const ownRuns = runs.filter((run) => !run.inherited)
  const buildTokens = ownRuns.reduce((sum, { mode, usage }) => {
    if (!usage || mode === 'plan' || mode === 'ask') return sum
    sum.input += usage.inputTokens ?? usage.input_tokens ?? usage.input ?? 0
    sum.output += usage.outputTokens ?? usage.output_tokens ?? usage.output ?? 0
    return sum
  }, { input: 0, output: 0 })
  const subagentCount = new Set(childSessions
    .filter(child => child.sessionId && child.childKind !== 'workflow' && child.childKind !== 'fork')
    .map(child => child.sessionId)).size
  const turnCounts = ownRuns.reduce((counts, run) => {
    const mode = run.mode || 'unknown'
    counts.set(mode, (counts.get(mode) || 0) + 1)
    return counts
  }, new Map())
  const durationMs = session?.totals?.durationMs || 0
  const context = session?.context
  const used = context?.usedTokens
  const capacity = context?.maxTokens
  const hasContext = Number.isFinite(used) && used >= 0
  const hasCapacity = Number.isFinite(capacity) && capacity > 0
  const contextHint = context?.status === 'compacting' ? 'Compacting context…'
    : context?.status === 'awaiting_update' ? 'Compacted · awaiting next context report'
      : hasContext ? 'Latest provider report · updates as the agent runs'
        : ['codex', 'grok', 'claude'].includes(session?.provider) ? 'Waiting for a provider context report'
          : 'Context size unavailable from this provider'

  const base = ownRuns.length ? Math.min(...ownRuns.map((r) => r.startedAt)) : 0
  const now = Date.now()
  const points = ownRuns.map((r) => ({
    id: r.id,
    start: Math.max(0, Math.round(((r.startedAt || base) - base) / 1000)),
    end: Math.max(1, Math.round(((r.endedAt || now) - base) / 1000)),
    label: r.mode,
  }))
  const max = points.length ? Math.max(...points.map((p) => p.end)) || 1 : 1

  return (
    <DevScope id={devId} state={{ run: selectedId }}>
      <div className="metrics">
        <DevScope id="x8p2v6q" state={{ available: hasContext, status: context?.status }}>
          <Card>
            <CardHeader>Active Context</CardHeader>
            <CardSection>
              <div className="metrics__num">
                {hasContext ? formatNumber(used) : '—'}
                <span className="metrics__lbl-inline">{hasContext ? ` / ${hasCapacity ? formatNumber(capacity) : 'unknown'} tokens` : ''}</span>
              </div>
              {hasContext && hasCapacity && (
                <ProgressBar
                  label={`${Math.round((used / capacity) * 100)}% of window used`}
                  value={Math.min(used, capacity)}
                  max={capacity}
                  showValue
                  status={used >= capacity * 0.9 ? 'failed' : 'uploading'}
                  addClassName="metric-bar"
                />
              )}
              <p className="metrics__lbl" title={context?.updatedAt ? new Date(context.updatedAt).toLocaleString() : undefined}>
                {contextHint}
              </p>
            </CardSection>
          </Card>
        </DevScope>

        <Card>
          <CardRow>
            <CardSection>
              <CardLabel>Total Tokens</CardLabel>
              <div className="metrics__stat-val">{formatCompactNumber(total)}</div>
              <div className="metrics__stat-sub">{formatNumber(total)} tok</div>
            </CardSection>
            <CardSection>
              <CardLabel>Duration</CardLabel>
              <div className="metrics__stat-val">{formatDuration(durationMs)}</div>
              <div className="metrics__stat-sub">{Math.round(durationMs / 1000)}s</div>
            </CardSection>
            <CardSection>
              <CardLabel>Runs</CardLabel>
              <div className="metrics__stat-val">{ownRuns.length}</div>
              <div className="metrics__stat-sub">turns</div>
            </CardSection>
          </CardRow>
          <CardRow>
            <CardSection>
              <CardLabel>Input : output</CardLabel>
              <TokenRatio tokens={tokens} />
              <div className="metrics__stat-sub">All runs</div>
            </CardSection>
            <CardSection>
              <CardLabel>Input : output</CardLabel>
              <TokenRatio tokens={buildTokens} />
              <div className="metrics__stat-sub">No plan/ask</div>
            </CardSection>
            <CardSection>
              <CardLabel>Subagents</CardLabel>
              <div className="metrics__stat-val">{formatNumber(subagentCount)}</div>
              <div className="metrics__stat-sub">Spawned</div>
            </CardSection>
          </CardRow>
          <CardSection>
            <CardLabel>Token Distribution</CardLabel>
            <div className="metrics__bars">
              <TokenBar label="Fresh input" value={freshInput} total={total} />
              <TokenBar label="Cached input (measured)" value={cacheRead} total={total} />
              <TokenBar label="Output" value={tokens.output || 0} total={total} />
            </div>
            <p className="metrics__lbl">Cache reuse is measured from provider reports, not guaranteed. Fresh input includes cache writes.</p>
            {session?.fork?.kind === 'native' && session.cacheConfiguration && (
              <p className="metrics__lbl">
                {!session.cacheConfiguration.sourceKnown ? 'The source predates saved tool configuration; comparison is unavailable.'
                  : `Compared with source: MCP endpoints ${session.cacheConfiguration.mcpEndpointsChanged ? 'changed' : 'unchanged'}; tool configuration ${session.cacheConfiguration.toolConfigurationChanged || session.cacheConfiguration.delegationDefinitionsChanged ? 'changed' : 'unchanged'}.`}
                {' '}The effect on the provider’s cache prefix is unknown.
              </p>
            )}
            {cacheWrite > 0 && <p className="metrics__lbl">Cache writes within fresh input: {formatNumber(cacheWrite)} tokens</p>}
            {(tokens.reasoning || 0) > 0 && <p className="metrics__lbl">Reasoning within output: {formatNumber(tokens.reasoning)} tokens</p>}
          </CardSection>
        </Card>

        {points.length > 0 && (
          <DevScope id="hr7x1c4">
            <Card>
              <CardHeader>Run Timeline</CardHeader>
              <CardRow>
                <CardSection>
                  <CardLabel>Total Turns</CardLabel>
                  <div className="metrics__stat-val">{formatNumber(ownRuns.length)}</div>
                </CardSection>
                {Array.from(turnCounts, ([mode, count]) => (
                  <CardSection key={mode}>
                    <CardLabel>{mode}</CardLabel>
                    <div className="metrics__stat-val">{formatNumber(count)}</div>
                  </CardSection>
                ))}
              </CardRow>
              <CardSection>
                <div className="metrics__timeline">
                  <Timeline
                    points={points}
                    min={0}
                    max={max}
                    tickCount={5}
                    selectedId={selectedId}
                    select={setSelectedId}
                    move={() => {}}
                  />
                </div>
              </CardSection>
            </Card>
          </DevScope>
        )}
      </div>
    </DevScope>
  )
}

export default MetricsPanel
