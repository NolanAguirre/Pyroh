import { useState } from 'react'
import { Button, DevScope, FormDate } from 'component-library'
import UsageCard, { UsageTime } from '../components/Usage/UsageCard'
import useUsage, { defaultRange, rangeError } from '../components/Usage/useUsage'
import './UsageView.css'

const UsageView = ({ onBack }) => {
  const { data, loading, error, now, range, load } = useUsage()
  const [draft, setDraft] = useState(defaultRange)
  const validation = rangeError(draft)
  const subscriptions = data?.subscriptions || []
  const accounts = data?.api || []
  const apply = (event) => {
    event.preventDefault()
    if (!validation) load(draft)
  }

  return (
    <DevScope id="usage-page" state={{ loading, range, error }}>
      <div className="usage">
        <header className="usage__topbar row">
          <Button variant="secondary" size="sm" onClick={onBack} devId="usage-back">Back</Button>
          <div><h1>Usage</h1><p className="usage__muted">This machine · configured accounts</p></div>
        </header>
        <main className="usage__body column">
          <form className="usage__controls row" onSubmit={apply} aria-label="Usage date range">
            <label className="usage__date column">Start (UTC)<FormDate aria-label="Start date UTC" field={{ name: 'usage-start', value: draft.start, onChange: (event) => setDraft((current) => ({ ...current, start: event.target.value })) }} max={draft.end} /></label>
            <label className="usage__date column">End (UTC)<FormDate aria-label="End date UTC" field={{ name: 'usage-end', value: draft.end, onChange: (event) => setDraft((current) => ({ ...current, end: event.target.value })) }} min={draft.start} max={new Date(now).toISOString().slice(0, 10)} /></label>
            <Button type="submit" variant="secondary" size="sm" disabled={loading || !!validation} devId="usage-apply">Apply dates</Button>
            <Button type="button" variant="secondary" size="sm" disabled={loading || !!validation} onClick={() => load(draft, true)} devId="usage-refresh">Refresh</Button>
          </form>
          {validation && <p role="alert" className="usage__error">{validation}</p>}
          <p className="usage__muted">Dates include both days in UTC, up to 366 days. Subscription limits reflect the latest fetched windows.</p>
          <div role="status" aria-live="polite">{loading ? 'Loading usage…' : data ? `Showing ${data.range?.start || range.start} through ${data.range?.end || range.end} (UTC)` : ''}</div>
          {error && <div className="usage__error column" role="alert"><p>Could not load usage: {error}</p><Button variant="secondary" size="sm" onClick={() => load(range, range.refresh)} devId="usage-retry">Retry</Button></div>}
          {data && (
            <>
              <section className="usage__group column" aria-labelledby="usage-subscriptions">
                <h2 id="usage-subscriptions">Subscriptions</h2>
                <div className="usage__grid">
                  {subscriptions.map((item) => {
                    return <UsageCard key={item.id} item={item} subscription now={now} />
                  })}
                </div>
                {!subscriptions.length && <p className="usage__muted">No subscription usage reported for this machine.</p>}
              </section>
              <section className="usage__group column" aria-labelledby="usage-api">
                <h2 id="usage-api">API spending and credits</h2>
                <p className="usage__muted">The dates apply to spending and daily history. Balances reflect the latest fetch. Provider totals may include activity outside Harness, and accounts can overlap.</p>
                <div className="usage__grid">
                  {accounts.map((item) => {
                    return <UsageCard key={item.id} item={item} now={now} includedLabel={accounts.find((account) => account.id === item.includedIn)?.label} />
                  })}
                </div>
                {!accounts.length && <p className="usage__muted">No API spending reported for this machine.</p>}
              </section>
              <p className="usage__muted">Generated: <UsageTime value={data.generatedAt} /></p>
            </>
          )}
        </main>
      </div>
    </DevScope>
  )
}

export default UsageView
