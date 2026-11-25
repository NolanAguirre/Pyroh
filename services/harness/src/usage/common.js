const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null
const nonnegative = value => number(value) !== null && value >= 0 ? value : null
const numeric = value => typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) ? number(Number(value)) : number(value)
const timestamp = seconds => nonnegative(seconds) !== null && seconds > 0 && seconds < 8640000000000
  ? new Date(seconds * 1000).toISOString() : null
const unavailable = (status, message, configuration = []) => ({ status, message, configuration, windows: [], totals: [], history: [], balances: [] })
const failure = (status, message) => Object.assign(new Error(message), { usageStatus: status })

// Remote error bodies can contain credentials or account details. Never forward them.
const requestJson = async (url, options = {}) => {
  const response = await fetch(url, { ...options, redirect: 'error', signal: options.signal || AbortSignal.timeout(20000) })
  if (!response.ok) {
    const status = [401, 403].includes(response.status) ? 'missing_credentials' : 'unavailable'
    throw failure(status, [401, 403].includes(response.status)
      ? 'Provider denied access. Check billing credentials and permissions.'
      : response.status === 429 ? 'Provider rate limited this request. Try again later.' : 'Provider usage is temporarily unavailable.')
  }
  return response.json().catch(() => { throw failure('unavailable', 'Provider returned an unreadable usage response.') })
}

const sumMoney = rows => {
  const totals = new Map()
  for (const row of rows) {
    if (number(row.amount) === null || !/^[a-zA-Z]{3}$/.test(row.currency || '')) continue
    const currency = row.currency.toUpperCase()
    totals.set(currency, (totals.get(currency) || 0) + row.amount)
  }
  return [...totals].map(([currency, amount]) => ({ currency, amount }))
}

const parseRange = (start, end) => {
  const today = new Date().toISOString().slice(0, 10)
  const first = `${today.slice(0, 7)}-01`
  const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  start = start === undefined ? first : start
  end = end === undefined ? today : end
  if (!date(start) || !date(end) || start > end || end > today) throw failure('invalid_range', 'Choose valid UTC dates, ending no later than today.')
  const startMs = Date.parse(`${start}T00:00:00Z`)
  const endMs = Date.parse(`${end}T00:00:00Z`) + 86400000
  if (endMs - startMs > 366 * 86400000) throw failure('invalid_range', 'Choose a range of at most 366 days.')
  return { start, end, startMs, endMs, startTime: startMs / 1000, endTime: Math.min(endMs / 1000, Math.floor(Date.now() / 1000)) }
}

module.exports = { number, nonnegative, numeric, timestamp, unavailable, failure, requestJson, sumMoney, parseRange }
