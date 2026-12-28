const { numeric, requestJson, sumMoney, unavailable } = require('./common')

const base = {
  id: 'fal', label: 'fal',
  source: { label: 'fal model usage', url: 'https://fal.ai/docs/platform-apis/v1/models/usage' },
  scope: 'Model spending in the configured fal workspace only. The current credit balance is independent of the selected dates.',
}
const configuration = ['FAL_BILLING_KEY', 'FAL_API_KEY', 'FAL_KEY']
const permissions = 'Use a fal key with billing and model usage access.'

const money = (value, currency) => {
  const amount = numeric(value)
  if (amount === null || typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency)) return null
  return { amount, currency: currency.toUpperCase() }
}

const readBalance = async headers => {
  const data = await requestJson('https://api.fal.ai/v1/account/billing?expand=credits', { headers })
  const balance = money(data?.credits?.current_balance, data?.credits?.currency)
  return balance && { label: 'Current credit balance', ...balance }
}

const readUsage = async (range, headers) => {
  const url = new URL('https://api.fal.ai/v1/models/usage')
  url.searchParams.set('start', new Date(range.startMs).toISOString())
  url.searchParams.set('end', new Date(range.endMs).toISOString())
  url.searchParams.set('timeframe', 'day')
  url.searchParams.set('timezone', 'UTC')
  url.searchParams.set('bound_to_timeframe', 'false')
  const signal = AbortSignal.timeout(45000)
  const seen = new Set()
  const days = new Map()
  let incomplete = false
  let denied = false
  while (true) {
    let page
    try {
      page = await requestJson(url.href, { headers, signal })
    } catch (error) {
      denied = error?.usageStatus === 'missing_credentials'
      incomplete = seen.size > 0
      break
    }
    if (!Array.isArray(page?.time_series)) {
      incomplete = seen.size > 0
      break
    }
    for (const bucket of page.time_series) {
      const at = typeof bucket?.bucket === 'string' ? Date.parse(bucket.bucket) : NaN
      if (!Number.isFinite(at) || at < range.startMs || at >= range.endMs || !Array.isArray(bucket.results)) {
        incomplete = true
        continue
      }
      const date = new Date(at).toISOString().slice(0, 10)
      const rows = days.get(date) || []
      for (const row of bucket.results) {
        const cost = money(row?.cost_total ?? row?.cost, row?.currency)
        if (cost) rows.push(cost)
        else incomplete = true
      }
      days.set(date, rows)
    }
    if (page.has_more === false) break
    const cursor = page.next_cursor
    if (page.has_more !== true || typeof cursor !== 'string' || !cursor.trim() || seen.has(cursor)) {
      incomplete = true
      break
    }
    seen.add(cursor)
    url.searchParams.set('cursor', cursor)
  }

  // A day can span pages. Keep reported subtotals separate from complete period totals.
  const history = [...days.keys()].sort().flatMap(date => sumMoney(days.get(date)).map(row => ({ date, ...row })))
  const totals = incomplete ? [] : sumMoney(history)
  return { history, totals, incomplete, denied }
}

const getFal = async (range, apiKey) => {
  if (typeof apiKey !== 'string' || !apiKey.trim()) return { ...base, ...unavailable('missing_credentials', permissions, configuration) }
  const headers = { Authorization: `Key ${apiKey.trim()}` }
  const [balance, usage] = await Promise.all([
    readBalance(headers).catch(error => ({ denied: error?.usageStatus === 'missing_credentials' })),
    readUsage(range, headers),
  ])
  const balances = balance?.amount != null ? [balance] : []
  const denied = balance?.denied || usage.denied
  const { totals, history, incomplete } = usage
  const status = totals.length && balances.length ? 'available'
    : incomplete || balances.length || totals.length ? 'partial' : denied ? 'missing_credentials' : 'unavailable'
  const message = [
    incomplete ? 'Model usage is incomplete. Daily amounts may be partial and the period total is unavailable.'
      : totals.length ? 'Estimated model charges after discounts.' : 'Model spending is unavailable for this period.',
    !balances.length && 'Current credit balance unavailable.',
    denied && permissions,
  ].filter(Boolean).join(' ')
  return { ...base, status, totals, history, balances, message, configuration: denied ? configuration : [] }
}

module.exports = { getFal }
