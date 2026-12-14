import ContextSpend from './ContextSpend'
import './ChatMetrics.css'

const format = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value.toLocaleString() : 'Unknown'
const activityLabel = value => {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return 'Unknown'
  return new Date(value).toLocaleString()
}

const ChatMetrics = ({ metrics, loading = false, error = '' }) => {
  const usage = metrics?.usage
  const tokens = [
    ['Input', usage?.input],
    ['Output', usage?.output],
    ['Cached input read', usage?.cacheRead],
    ['Cache write', usage?.cacheWrite],
    ['Reasoning output', usage?.reasoning],
    ['Total spent', usage?.total]
  ]
  return (
    <section className="chat-metrics column card-section" aria-label="Context and token usage" aria-busy={loading}>
      <h3 className="chat-metrics__title">Context and tokens</h3>
      {loading && <p className="chat-metrics__status" role="status">Loading token usage…</p>}
      {error && <p className="chat-metrics__error" role="alert">{error}</p>}
      {!loading && !error && !metrics && <p className="chat-metrics__status">Token usage is unavailable.</p>}
      <ContextSpend metrics={metrics} />
      <dl className="chat-metrics__usage">
        {tokens.map(([label, value]) => (
          <div className="chat-metrics__metric row" key={label}>
            <dt>{label}</dt>
            <dd>{format(value)} tokens</dd>
          </div>
        ))}
      </dl>
      <p className="chat-metrics__note">Spend counts requests made on this branch. Cached tokens are included in input. Reasoning tokens are included in output.</p>
      {metrics?.usage?.unknown?.length > 0 && <p className="chat-metrics__note">Some usage was not reported. Unknown counts are not zero.</p>}
      {(metrics?.inheritance?.messageCount > 0 || metrics?.inheritance?.status === 'unknown') && (
        <div className="chat-metrics__inherited column">
          <p>Inherited transcript: {format(metrics?.inheritedTranscript?.tokens)} tokens</p>
          <p>Prior spend in inherited messages: {format(metrics?.inheritedUsage?.total)} tokens</p>
          <p className="chat-metrics__note">Prior spend is separate from this branch and does not measure transcript size.</p>
        </div>
      )}
      <p className="chat-metrics__note">Last known completed provider request: {activityLabel(metrics?.cache?.lastActivityAt)}. Cache availability is unknown.</p>
    </section>
  )
}

export default ChatMetrics
