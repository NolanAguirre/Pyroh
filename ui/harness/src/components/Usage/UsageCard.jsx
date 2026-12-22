import { Card, CardHeader } from 'component-library'

const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const number = (value) => finite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: 6 }) : 'Unavailable'
const timestamp = (value) => value ? Date.parse(value) : NaN
const statusLabel = (status) => (status || 'unavailable').replaceAll('_', ' ')
const expired = (window, now) => timestamp(window.resetsAt) <= now

const amount = ({ amount: value, currency, unit }) => {
  if (!finite(value)) return 'Unavailable'
  if (unit) return `${number(value)} ${unit}${currency ? ` (${currency})` : ''}`
  return `${number(value)} ${currency || '(currency not reported)'}`
}

export const UsageTime = ({ value }) => {
  if (!Number.isFinite(timestamp(value))) return <span>Not reported</span>
  return <time dateTime={value}>{new Date(value).toLocaleString(undefined, { timeZone: 'UTC', timeZoneName: 'short' })}</time>
}

const Source = ({ source }) => {
  if (!source) return <span>Source not reported</span>
  if (!/^https?:\/\//i.test(source.url || '')) return <span>{source.label || 'Source not reported'}</span>
  return <a href={source.url} target="_blank" rel="noreferrer">{source.label || 'Source'}</a>
}

const AmountList = ({ title, rows }) => {
  if (!rows?.length) return null
  return (
    <section className="usage__section">
      <h4>{title}</h4>
      <dl className="usage__values">
        {rows.map((row, index) => {
          return <div className="usage__value row" key={`${row.label}-${index}`}><dt>{row.label}</dt><dd>{amount(row)}</dd></div>
        })}
      </dl>
    </section>
  )
}

const UsageWindow = ({ window, now, stale }) => {
  const isExpired = expired(window, now)
  const hasRemaining = finite(window.remainingPercent)
  return (
    <section className="usage__window column" aria-label={window.label}>
      <div className="usage__value row">
        <h4>{window.label}</h4>
        <span>{isExpired ? 'Stale · reset passed' : stale ? 'Stale' : window.status ? statusLabel(window.status) : ''}</span>
      </div>
      {hasRemaining ? (
        <>
          <strong>{number(window.remainingPercent)}% remaining</strong>
          <progress className="usage__progress" max="100" value={Math.min(100, Math.max(0, window.remainingPercent))} aria-label={`${window.label} remaining`} />
        </>
      ) : finite(window.remainingAmount) ? (
        <strong>{number(window.remainingAmount)} remaining</strong>
      ) : <p className="usage__muted">Remaining usage unavailable</p>}
      {finite(window.usedPercent) && <p className="usage__muted">{number(window.usedPercent)}% used</p>}
      <p className="usage__muted">
        {finite(window.windowMinutes) && <span>{number(window.windowMinutes)} minute window · </span>}
        {isExpired ? 'Reported reset: ' : 'Resets: '}<UsageTime value={window.resetsAt} />
      </p>
    </section>
  )
}

const History = ({ item, subscription }) => {
  const rows = item.history || []
  return (
    <section className="usage__section">
      {item.historyMessage && <p className="usage__muted">{item.historyMessage}</p>}
      {rows.length ? (
        <details className="usage__history">
          <summary>Daily history ({rows.length} records)</summary>
          <div className="usage__table-scroll" tabIndex={0} role="region" aria-label={`${item.label} daily history`}>
            <table className="usage__table">
              <caption>{item.label} · reported daily {subscription ? 'tokens' : 'spending'} (UTC)</caption>
              <thead><tr><th scope="col">Date</th>{!subscription && <th scope="col">Label</th>}<th scope="col">{subscription ? 'Tokens' : 'Amount'}</th></tr></thead>
              <tbody>
                {rows.map((row, index) => {
                  return (
                    <tr key={`${row.date}-${index}`}>
                      <th scope="row">{row.date}</th>
                      {!subscription && <td>{row.label || '—'}</td>}
                      <td>{subscription ? number(row.tokens) : amount(row)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </details>
      ) : <p className="usage__muted">Daily history unavailable.</p>}
    </section>
  )
}

const UsageCard = ({ item, subscription = false, now, includedLabel }) => {
  const windows = item.windows || []
  const aged = finite(item.staleAfterMs) && Number.isFinite(timestamp(item.fetchedAt)) && now >= timestamp(item.fetchedAt) + item.staleAfterMs
  const stale = aged || windows.some((window) => expired(window, now)) || item.status === 'stale'
  const status = stale && ['available', 'partial', 'stale'].includes(item.status) ? 'stale' : item.status || 'unavailable'
  const totals = item.totals || []
  const hasTotal = totals.some((total) => finite(total.amount))

  return (
    <article className="usage__card" aria-label={item.label}>
      <Card>
        <CardHeader>
          <div className="usage__value row"><h3>{item.label}</h3><span className={`usage__status usage__status--${status}`}>{statusLabel(status)}</span></div>
        </CardHeader>
        <div className="usage__card-body card-section column">
          {item.message && <p>{item.message}</p>}
          {stale && <p className="usage__warning">Saved data is stale. Refresh to check current usage.</p>}
          {item.scope && <p className="usage__muted">Scope: {item.scope}</p>}
          {item.includedIn && <p className="usage__muted">Included in {includedLabel || item.includedIn}. Do not add this card to that account’s spending.</p>}
          {subscription ? (
            windows.length ? windows.map((window) => {
              return <UsageWindow key={window.id} window={window} now={now} stale={aged || item.status === 'stale'} />
            }) : <p className="usage__muted">Subscription limits unavailable.</p>
          ) : (
            <section className="usage__section">
              <h4>Reported spending</h4>
              {hasTotal ? totals.map((total, index) => {
                return <p className="usage__total" key={`${total.currency}-${index}`}>{amount(total)}</p>
              }) : <p className="usage__muted">Spending unavailable. No charge amount reported.</p>}
            </section>
          )}
          {!!item.metrics?.length && (
            <dl className="usage__values">
              {item.metrics.map((metric, index) => {
                return <div className="usage__value row" key={`${metric.label}-${index}`}><dt>{metric.label}</dt><dd>{number(metric.value)}{finite(metric.value) && metric.unit ? ` ${metric.unit}` : ''}</dd></div>
              })}
            </dl>
          )}
          <AmountList title="Reported credits and spending limits" rows={item.balances} />
          <AmountList title="Spending details (subsets of totals)" rows={item.details} />
          <AmountList title="Agent lifetime charges (outside date-range totals)" rows={item.lifetime} />
          <History item={item} subscription={subscription} />
          {!!item.configuration?.length && <section className="usage__section"><h4>Configuration needed</h4><ul>{item.configuration.map((line, index) => {
            return <li key={index}>{line}</li>
          })}</ul></section>}
          <footer className="usage__metadata column">
            <Source source={item.source} />
            <span>Fetched: <UsageTime value={item.fetchedAt} /></span>
            {item.lastAttemptAt && item.lastAttemptAt !== item.fetchedAt && <span>Last attempt: <UsageTime value={item.lastAttemptAt} /></span>}
          </footer>
        </div>
      </Card>
    </article>
  )
}

export default UsageCard
