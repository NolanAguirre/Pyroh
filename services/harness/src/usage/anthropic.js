const config = require('./config')
const { cached, digest } = require('./cache')
const { numeric, unavailable, failure, requestJson, sumMoney } = require('./common')

const source = { label: 'Anthropic organization Cost Analytics API', url: 'https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api' }

const readCosts = async range => {
  const earliest = Math.max(Date.parse('2026-01-01T00:00:00Z'), Date.now() - 365 * 86400000)
  if (range.startMs < earliest) return unavailable('unsupported', 'Anthropic Cost Analytics supports dates from January 2026 within the past 365 days. Choose a later start date.')
  const history = []
  const refreshTimes = []
  const signal = AbortSignal.timeout(45000)
  // Hour buckets retain completed hours today. The API rounds both bounds down.
  const endMs = Math.floor(range.endTime / 3600) * 3600000
  for (let startMs = range.startMs; startMs < endMs; startMs += 31 * 86400000) {
    const stopMs = Math.min(startMs + 31 * 86400000, endMs)
    let page = null
    const seen = new Set()
    do {
      const url = new URL('https://api.anthropic.com/v1/organizations/analytics/cost')
      for (const [key, value] of Object.entries({ starting_at: new Date(startMs).toISOString(), ending_at: new Date(stopMs).toISOString(),
        time_bucket_width: '1h', order_by: 'time', order: 'asc', limit: 1000 })) url.searchParams.set(key, value)
      if (page) url.searchParams.set('page', page)
      const data = await requestJson(url, { signal, headers: { 'x-api-key': config.anthropicKey,
        'anthropic-version': '2026-10-21', 'anthropic-beta': 'analytics-usage-cost-2026-08-24' } })
      if (!Array.isArray(data.data) || typeof data.has_more !== 'boolean') throw failure('unavailable', 'Anthropic returned an unsupported cost response.')
      if (typeof data.data_refreshed_at === 'string' && Number.isFinite(Date.parse(data.data_refreshed_at))) refreshTimes.push(data.data_refreshed_at)
      for (const row of data.data) {
        const amount = numeric(row.cost?.amount)
        const at = Date.parse(row.starting_at)
        if (amount === null || row.cost?.currency !== 'USD' || !Number.isFinite(at)) throw failure('unavailable', 'Anthropic omitted cost fields. A complete total is unavailable.')
        history.push({ date: new Date(at).toISOString().slice(0, 10), amount: amount / 100, currency: 'USD' })
      }
      page = data.has_more ? data.next_page : null
      if (data.has_more && (typeof page !== 'string' || !page || seen.has(page))) throw failure('unavailable', 'Anthropic cost pagination was incomplete.')
      if (page) seen.add(page)
    } while (page)
  }
  const daily = [...new Set(history.map(row => row.date))].sort().flatMap(date => sumMoney(history.filter(row => row.date === date)).map(total => ({ date, ...total })))
  const dataAsOf = refreshTimes.sort()[0] || null
  return { status: history.length ? 'available' : 'unavailable', totals: sumMoney(history), history: daily,
    scope: 'Configured Anthropic organization',
    message: `Reported costs after discounts and before credits. Seat fees, commitments and subscription API-equivalent costs are excluded. Current hour is excluded. Data may lag up to 24 hours.${dataAsOf ? ` Provider data refreshed ${dataAsOf}.` : ' Provider freshness was not reported.'}${!history.length ? ' No cost rows returned for this range.' : ''}` }
}

const getAnthropic = async (range, refresh) => ({ id: 'anthropic', label: 'Claude API / organization spending', source,
  ...(!config.anthropicKey
    ? unavailable('missing_credentials', 'API spending needs an organization admin key, separate from Claude subscription login.', ['ANTHROPIC_ADMIN_API_KEY'])
    : await cached({ id: 'anthropic-cost', scope: digest(config.anthropicKey), range, refresh, load: () => readCosts(range) })) })

module.exports = { getAnthropic }
