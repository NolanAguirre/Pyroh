const config = require('./config')
const { cached, digest } = require('./cache')
const { numeric, unavailable, failure, requestJson, sumMoney } = require('./common')

const source = { label: 'xAI Management API · usage, prepaid balance and spending limits', url: 'https://docs.x.ai/developers/rest-api-reference/management/billing' }
const endpoint = name => `https://management-api.x.ai/v1/billing/teams/${encodeURIComponent(config.xaiTeam)}/${name}`
const headers = () => ({ Authorization: `Bearer ${config.xaiKey}`, 'Content-Type': 'application/json' })
const dateTime = seconds => new Date(seconds * 1000).toISOString().slice(0, 19).replace('T', ' ')

const readUsage = async range => {
  const signal = AbortSignal.timeout(45000)
  const readSlice = async (start, end) => {
    const payload = await requestJson(endpoint('usage'), { signal, method: 'POST', headers: headers(),
      body: JSON.stringify({ analyticsRequest: {
        timeRange: { startTime: dateTime(start), endTime: dateTime(end), timezone: 'Etc/UTC' },
        timeUnit: 'TIME_UNIT_DAY', values: [{ name: 'usd', aggregation: 'AGGREGATION_SUM' }], groupBy: [], filters: [],
      } }),
    })
    if (!Array.isArray(payload.timeSeries) || typeof payload.limitReached !== 'boolean') throw failure('unavailable', 'xAI returned an unsupported usage response.')
    if (payload.limitReached) {
      // This API has no page token. Retry smaller non-overlapping date slices.
      const middle = Math.floor((start + end) / 2 / 86400) * 86400
      if (middle <= start || middle >= end) throw failure('unavailable', 'xAI truncated a daily usage result. Complete spending is unavailable.')
      return [...await readSlice(start, middle), ...await readSlice(middle, end)]
    }
    const rows = []
    for (const series of payload.timeSeries) {
      if (!Array.isArray(series.dataPoints)) throw failure('unavailable', 'xAI omitted usage points.')
      for (const point of series.dataPoints) {
        const amount = numeric(point.values?.[0])
        const at = typeof point.timestamp === 'string' ? Date.parse(point.timestamp) : NaN
        if (amount === null || !Number.isFinite(at) || at < start * 1000 || at >= end * 1000) throw failure('unavailable', 'xAI omitted valid usage amounts or dates.')
        rows.push({ date: new Date(at).toISOString().slice(0, 10), amount, currency: 'USD' })
      }
    }
    return rows
  }
  const rows = await readSlice(range.startTime, range.endTime)
  const history = [...new Set(rows.map(row => row.date))].sort().map(date => ({ date, ...sumMoney(rows.filter(row => row.date === date))[0] }))
  return { status: history.length ? 'available' : 'unavailable', totals: sumMoney(history), history,
    message: history.length ? 'Provider-reported xAI API usage costs. Recent data may lag.' : 'xAI returned no usage points. No zero spending is assumed.' }
}

const readBalance = async () => {
  const payload = await requestJson(endpoint('prepaid/balance'), { headers: headers() })
  const cents = numeric(payload.total?.val)
  if (cents === null) throw failure('unavailable', 'xAI did not report a prepaid balance.')
  return { status: 'available', balances: [{ label: 'Current prepaid ledger balance (negative means credit)', amount: cents / 100, currency: 'USD' }] }
}

const readLimits = async () => {
  const payload = await requestJson(endpoint('postpaid/spending-limits'), { headers: headers() })
  const balances = []
  for (const [key, label] of [['softSl', 'User-set monthly postpaid spending limit (not credit)'], ['effectiveSl', 'Effective monthly postpaid spending limit (not credit)']]) {
    const cents = numeric(payload.spendingLimits?.[key]?.val)
    if (cents !== null && cents >= 0) balances.push({ label, amount: cents / 100, currency: 'USD' })
  }
  if (!balances.length) throw failure('unavailable', 'xAI did not report a spending limit.')
  return { status: 'available', balances }
}

const getXai = async (range, refresh) => {
  const base = { id: 'xai', label: 'Grok · xAI API', source }
  if (!config.xaiKey || !config.xaiTeam) return { ...base, ...unavailable('missing_credentials',
    'xAI API billing needs a management key and team ID, separate from Grok subscription login and inference API keys.', ['XAI_MANAGEMENT_API_KEY', 'XAI_TEAM_ID']) }
  const scope = digest([config.xaiKey, config.xaiTeam])
  const [usage, balance, limits] = await Promise.all([
    cached({ id: 'xai-usage', scope, range, refresh, load: () => readUsage(range) }),
    cached({ id: 'xai-balance', scope, refresh, load: readBalance }),
    cached({ id: 'xai-limits', scope, refresh, load: readLimits }),
  ])
  const parts = [usage, balance, limits]
  const hasData = parts.some(part => ['available', 'stale'].includes(part.status))
  const status = parts.every(part => part.status === 'available') ? 'available'
    : parts.some(part => part.status === 'stale') ? 'stale' : hasData ? 'partial' : usage.status
  return { ...base, ...usage, status,
    fetchedAt: parts.map(part => part.fetchedAt).filter(Boolean).sort()[0] || null,
    lastAttemptAt: parts.map(part => part.lastAttemptAt).filter(Boolean).sort().at(-1) || null,
    balances: [balance, limits].flatMap(part => (part.balances || []).map(row => ({ ...row,
      label: `${row.label}${part.status === 'stale' ? ' (stale)' : ''}` }))),
    scope: 'Configured xAI team. Current balance and limits are independent of the selected date range.',
    message: `${usage.message || ''} Prepaid balances use the provider ledger sign. A spending limit is not provider credit. Grok subscription allowance is separate.${balance.message ? ` Balance: ${balance.message}` : ''}${limits.message ? ` Limits: ${limits.message}` : ''}`,
  }
}

module.exports = { getXai }
