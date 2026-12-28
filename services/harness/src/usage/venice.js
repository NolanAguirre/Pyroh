const { numeric, requestJson, unavailable } = require('./common')

const base = {
  id: 'venice',
  label: 'Venice API',
  source: { label: 'Venice billing history', url: 'https://docs.venice.ai/api-reference/endpoint/billing/usage-history' },
  scope: 'API charges across the Venice account for the selected UTC dates. Balances are current. Each currency is reported separately.',
}
const keys = ['VENICE_API_KEY', 'VENICE_ADMIN_API_KEY']
const fields = [
  ['USD', 'usd', 'USD balance'],
  ['DIEM', 'diem', 'DIEM balance'],
  ['BUNDLED_CREDITS', 'bundledCredits', 'Bundled credits'],
  ['EARNED_CREDITS', 'earnedCredits', 'Earned credits'],
]
const currencies = new Set(fields.map(([currency]) => currency))
const get = (path, key, signal) => requestJson(`https://api.venice.ai/api/v1/${path}`, {
  headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
  signal,
})

const readBalances = async (apiKey, adminKey) => {
  const balances = []
  let denied = false
  let inactive = false
  try {
    const values = (await get('billing/balance', adminKey || apiKey))?.balances
    inactive = values?.diem === null
    let complete = true
    for (const [currency, field, label] of fields) {
      const value = values?.[field]
      if (value === null && currency !== 'USD') continue
      const amount = value === null ? 0 : numeric(value)
      if (amount === null) complete = false
      else balances.push({ currency, amount, label })
    }
    if (complete) return { balances, complete, inactive }
  } catch (error) {
    denied = error.usageStatus === 'missing_credentials'
  }

  if (apiKey) {
    try {
      const result = await get('api_keys/rate_limits', apiKey)
      const values = result?.data?.balances ?? result?.balances
      for (const [currency, , label] of fields) {
        if (currency === 'EARNED_CREDITS' || (currency === 'DIEM' && inactive)) continue
        const amount = numeric(values?.[currency])
        if (amount !== null && !balances.some(row => row.currency === currency)) {
          balances.push({ currency, amount, label: `${label} (API key)` })
        }
      }
    } catch (error) {
      denied ||= error.usageStatus === 'missing_credentials'
    }
  }
  return { balances, complete: false, inactive, denied: denied && !balances.length }
}

const readUsage = async ({ startMs, endMs }, key) => {
  const signal = AbortSignal.timeout(45000)
  const cursors = new Set()
  const daily = new Map()
  const spending = new Map()
  let query = new URLSearchParams({
    startTimestamp: new Date(startMs).toISOString(),
    endTimestamp: new Date(endMs).toISOString(),
    pageSize: '1000',
  })
  let complete = false
  let denied = false
  let invalid = false
  while (cursors.size < 100 && !signal.aborted) {
    let page
    try {
      page = await get(`billing/usage-history?${query}`, key, signal)
    } catch (error) {
      denied = error.usageStatus === 'missing_credentials'
      break
    }
    if (!Array.isArray(page?.data) || page.data.length > 1000) break
    for (const row of page.data) {
      // API charges can lack inference details. A null key identifies non-API ledger entries.
      if (row?.apiKeyId === null) continue
      const amount = numeric(row?.amount)
      if (amount !== null && amount >= 0) continue
      const at = typeof row?.timestamp === 'string' && /T.*(Z|[+-]\d\d:\d\d)$/.test(row.timestamp)
        ? Date.parse(row.timestamp) : NaN
      if (typeof row?.apiKeyId !== 'string' || !row.apiKeyId.trim() || amount === null
        || !currencies.has(row.currency) || !Number.isFinite(at)) {
        invalid = true
        continue
      }
      if (at < startMs || at >= endMs) continue
      const { currency } = row
      const date = new Date(at).toISOString().slice(0, 10)
      const id = `${date}:${currency}`
      const total = (spending.get(currency) ?? 0) - amount
      if (!Number.isFinite(total)) {
        invalid = true
        continue
      }
      spending.set(currency, total)
      daily.set(id, { date, currency, amount: (daily.get(id)?.amount ?? 0) - amount })
    }
    const cursor = page.nextCursor
    if (cursor === null) {
      complete = !invalid
      break
    }
    if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(cursor) || cursors.has(cursor)) break
    cursors.add(cursor)
    query = new URLSearchParams({ cursor })
  }
  const history = [...daily.values()].sort((a, b) => a.date.localeCompare(b.date))
  const totals = complete ? [...spending].map(([currency, amount]) => ({ currency, amount })) : []
  return { history, totals, complete, denied }
}

const getVenice = async (range, { apiKey, adminKey } = {}) => {
  if (!apiKey && !adminKey) return { ...base, ...unavailable('missing_credentials',
    'Configure a Venice API key. An admin key provides access to account usage history.', keys) }

  const [balance, usage] = await Promise.all([
    readBalances(apiKey, adminKey),
    readUsage(range, adminKey || apiKey),
  ])
  const { balances } = balance
  const { history, totals } = usage
  const configuration = []
  const messages = []
  if (usage.denied) {
    configuration.push('VENICE_ADMIN_API_KEY')
    messages.push(adminKey ? 'Venice denied history access. Check the admin key and its permissions.'
      : 'Configure a Venice admin key to read usage history.')
  } else if (!usage.complete) messages.push('Venice usage history is incomplete. Period totals are unavailable.')
  else if (!totals.length) messages.push('Venice reported no API charges for these dates.')
  else messages.push('Spending includes API key charges only. Web app activity and account transfers are excluded.')

  if (balance.denied) {
    if (apiKey) configuration.push('VENICE_API_KEY')
    else if (!usage.denied) configuration.push('VENICE_ADMIN_API_KEY')
    messages.push('Venice denied balance access. Check key permissions.')
  } else if (!balance.complete) messages.push(balances.length
    ? 'Only some current balances are available.' : 'Current balances are unavailable.')
  if (balance.inactive) messages.push('DIEM is inactive.')

  const status = totals.length && balance.complete ? 'available'
    : history.length || balances.length ? 'partial'
      : configuration.length ? 'missing_credentials' : 'unavailable'
  return { ...base, status, configuration, message: messages.join(' '), windows: [], balances, totals, history,
    historyMessage: history.length && !usage.complete ? 'Partial history. Daily amounts may be incomplete.' : undefined }
}

module.exports = { getVenice }
