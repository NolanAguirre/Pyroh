const { nonnegative, numeric, requestJson, sumMoney, unavailable } = require('./common')

const base = {
  id: 'openrouter', label: 'OpenRouter API',
  source: { label: 'OpenRouter credits API', url: 'https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits' },
  scope: 'Account history covers credit spending only and excludes BYOK. Key figures are shown separately and never added to account spending.',
}
const apiVariable = 'OPENROUTER_API_KEY'
const managementVariable = 'OPENROUTER_MANAGEMENT_KEY'
const dayMs = 86400000
const utcDay = ms => new Date(ms).toISOString().slice(0, 10)
const credential = value => typeof value === 'string' ? value.trim() : ''
const spend = value => nonnegative(numeric(value))
const usd = (label, amount) => ({ label, amount, currency: 'USD' })

const read = async (path, token) => {
  if (!token) return {}
  try {
    const payload = await requestJson(`https://openrouter.ai/api/v1/${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    return { data: payload?.data }
  } catch (error) {
    return { denied: error?.usageStatus === 'missing_credentials' }
  }
}

const readCredits = async (apiKey, managementKey) => {
  const credits = await read('credits', managementKey || apiKey)
  if (credits.denied && managementKey && apiKey && apiKey !== managementKey) return read('credits', apiKey)
  return credits
}

const activityDay = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}([ T]\d\d:\d\d:\d\d(\.\d+)?(Z|\+00:00)?)?$/.test(value)) return null
  const date = value.slice(0, 10)
  const timestamp = value.replace(' ', 'T').replace(/(Z|\+00:00)$/, '')
  const ms = Date.parse(value.length === 10 ? date : `${timestamp}Z`)
  return Number.isFinite(ms) && utcDay(ms) === date ? date : null
}

const activityForRange = (rows, range, first, last) => {
  const daily = new Map()
  let malformed = false
  for (const row of rows) {
    const date = activityDay(row?.date)
    if (!date) {
      malformed = true
      continue
    }
    if (date < first || date > last || date < range.start || date > range.end) continue
    // A bad model row makes that day's account total incomplete.
    const usage = spend(row.usage)
    const previous = daily.get(date)
    daily.set(date, usage === null || previous === null ? null : numeric((previous ?? 0) + usage))
  }
  const history = [...daily.keys()].sort().filter(date => daily.get(date) !== null)
    .map(date => ({ date, ...usd('Account credit spending', daily.get(date)) }))
  const days = (range.endMs - range.startMs) / dayMs
  const complete = !malformed && history.length === days
  const totals = complete ? sumMoney(history).filter(row => Number.isFinite(row.amount)) : []
  return { history, totals }
}

const getOpenRouter = async (range, { apiKey, managementKey } = {}) => {
  apiKey = credential(apiKey)
  managementKey = credential(managementKey)
  if (!apiKey && !managementKey) return { ...base, ...unavailable('missing_credentials',
    'OpenRouter requires an API key or management key. The optional management key enables account history.',
    [apiVariable, managementVariable]) }

  const today = Math.floor(Date.now() / dayMs) * dayMs
  const first = utcDay(today - 30 * dayMs)
  const last = utcDay(today - dayMs)
  const overlaps = range.start <= last && range.end >= first
  const [credits, key, activity] = await Promise.all([
    readCredits(apiKey, managementKey),
    read('key', apiKey),
    read('activity', overlaps && managementKey),
  ])

  const balances = []
  const lifetime = []
  const metrics = []
  const messages = []
  const purchased = spend(credits.data?.total_credits)
  const used = spend(credits.data?.total_usage)
  if (used !== null) lifetime.push(usd('Account lifetime spending', used))
  if (purchased !== null && used !== null) balances.push(usd('Account credits remaining', purchased - used))
  else messages.push(credits.denied ? 'OpenRouter denied access to account credits.' : 'Account credits were unavailable.')

  const grants = spend(credits.data?.grant_credits)
  const grantUsage = spend(credits.data?.grant_usage)
  if (grants !== null && grantUsage !== null) balances.push(usd('Grant credits remaining', grants - grantUsage))
  else if (credits.data?.grant_credits != null || credits.data?.grant_usage != null) messages.push('Grant balance was incomplete.')

  if (apiKey) {
    const keyUsage = spend(key.data?.usage)
    if (keyUsage !== null) lifetime.push(usd('API key lifetime spending', keyUsage))
    for (const [field, period] of [['usage_daily', 'today'], ['usage_weekly', 'this week'], ['usage_monthly', 'this month']]) {
      const value = spend(key.data?.[field])
      if (value !== null) metrics.push({ label: `API key spending ${period} (UTC)`, value, unit: 'USD' })
    }
    const cap = numeric(key.data?.limit_remaining)
    if (cap !== null) balances.push(usd('API key spending cap remaining (key only)', cap))
    if (keyUsage === null || metrics.length !== 3 || (cap === null && key.data?.limit_remaining != null)) {
      messages.push(key.denied ? 'OpenRouter denied access to key usage.' : 'Some API key figures were unavailable.')
    }
  }

  const { history, totals } = Array.isArray(activity.data)
    ? activityForRange(activity.data, range, first, last)
    : { history: [], totals: [] }
  const window = `Account history covers the last 30 completed UTC days (${first} through ${last}).`
  if (!managementKey) messages.push('Account history requires a management key.')
  else if (!overlaps) messages.push('The selected dates fall outside the activity window.')
  else if (activity.denied) messages.push('OpenRouter denied access to account history.')
  else if (!totals.length) messages.push(history.length
    ? 'Partial history only. A complete total for the selected dates is unavailable.'
    : 'No complete daily spending records were available for the selected dates.')

  const message = [...messages, window].join(' ')
  if (!balances.length && !lifetime.length && !metrics.length && !history.length) {
    const denied = credits.denied || key.denied || activity.denied
    const configuration = []
    if (key.denied || (credits.denied && apiKey)) configuration.push(apiVariable)
    if (activity.denied || (credits.denied && managementKey)) configuration.push(managementVariable)
    return { ...base, ...unavailable(denied ? 'missing_credentials' : 'unavailable', message, configuration) }
  }
  return { ...base, status: messages.length ? 'partial' : 'available', message, balances, lifetime, metrics, history, totals }
}

module.exports = { getOpenRouter }
