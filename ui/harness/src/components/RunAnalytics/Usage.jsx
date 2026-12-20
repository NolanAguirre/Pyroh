import { Card, CardSection } from 'component-library'
import { formatDuration, formatNumber } from '../../format'

const tokenFields = [
  ['total', 'Tokens'],
  ['input', 'Input'],
  ['output', 'Output'],
  ['cacheRead', 'Cache read'],
  ['cacheWrite', 'Cache write'],
  ['reasoning', 'Reasoning'],
]

export const duration = value => {
  if (!Number.isFinite(value)) return 'Unknown'
  return value > 0 && value < 1000 ? `${formatNumber(value)} ms` : formatDuration(value)
}

export const tokens = value => Number.isFinite(value) ? formatNumber(value) : 'Unknown'

const measured = (value, count, turns) => {
  return count > 0 && count < turns ? `${value} (${count}/${turns})` : value
}

const totalTokens = total => measured(tokens(total.tokens.total), total.coverage.tokens.total, total.turns)

export const shortUsage = total => {
  if (!total.turns) return 'No turns'
  return `${formatNumber(total.turns)} ${total.turns === 1 ? 'turn' : 'turns'} · ${totalTokens(total)} tokens`
}

export const TokenCounts = ({ values, coverage, turns }) => {
  return (
    <dl className="run-analytics__grid">
      {tokenFields.map(([key, label]) => (
        <div key={key}>
          <dt>{label}</dt>
          <dd>{measured(tokens(values[key]), coverage?.tokens[key], turns)}</dd>
        </div>
      ))}
    </dl>
  )
}

const Breakdown = ({ label, total }) => {
  const { turns, durationMs, coverage } = total
  return (
    <div className="run-analytics__breakdown">
      <div className="run-analytics__row">
        <strong>{label}</strong>
        <span className="run-analytics__muted">
          {formatNumber(total.sessions)} sessions · {formatNumber(turns)} turns
          {turns > 0 && ` · ${measured(duration(durationMs), coverage.duration, turns)} summed time · ${coverage.complete}/${turns} complete`}
        </span>
      </div>
      {turns > 0 && <TokenCounts values={total.tokens} coverage={coverage} turns={turns} />}
    </div>
  )
}

export const Usage = ({ usage, outcome, partial, root }) => {
  const { combined, direct, delegated, elapsedMs } = usage
  const { coverage, turns } = combined
  const active = ['running', 'active', 'in_progress', 'starting', 'queued'].includes(outcome)
  return (
    <div className="run-analytics__column">
      <Card>
        <CardSection>
          <dl className="run-analytics__grid run-analytics__grid--summary">
            <div><dt>Outcome</dt><dd>{outcome || 'Unknown'}</dd></div>
            <div><dt>Elapsed</dt><dd>{duration(elapsedMs)}</dd></div>
            <div><dt>Sessions</dt><dd>{formatNumber(combined.sessions)}</dd></div>
            <div><dt>Turns</dt><dd>{formatNumber(turns)}</dd></div>
            <div><dt>Total tokens</dt><dd>{totalTokens(combined)}</dd></div>
            <div><dt>Usage coverage</dt><dd>{turns ? `${coverage.complete}/${turns} complete` : 'No turns'}</dd></div>
          </dl>
          {active && root && <p role="status">Work is in progress. Refresh for the latest figures.</p>}
          {(partial || coverage.partial > 0 || coverage.missing > 0) && (
            <p className="run-analytics__warning">
              Partial report{turns > 0 && ` · ${coverage.partial} turns with partial usage · ${coverage.missing} missing usage`}
            </p>
          )}
        </CardSection>
      </Card>
      {turns > 0 && (
        <details className="run-analytics__details">
          <summary>Tokens, direct and delegated work · Models ({combined.models.length})</summary>
          <p className="run-analytics__muted">
            Cache counts are included in input and reasoning in output. Fractions show how many turns reported a value.
            Summed time includes concurrent turns.
          </p>
          <Breakdown label="Combined" total={combined} />
          <Breakdown label="Direct" total={direct} />
          <Breakdown label="Delegated" total={delegated} />
          {combined.models.map(model => (
            <Breakdown
              key={JSON.stringify([model.provider, model.model])}
              label={`${model.provider || 'Unknown provider'} / ${modelLabel(model.model) || 'Unknown model'}`}
              total={model}
            />
          ))}
        </details>
      )}
    </div>
  )
}
import { modelLabel } from '../../common/modelLabel'
