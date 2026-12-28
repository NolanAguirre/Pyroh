const { numeric, requestJson, unavailable } = require('./common')

const base = {
  id: 'runpod', label: 'RunPod',
  source: { label: 'RunPod billing history', url: 'https://docs.runpod.io/api-reference-v2/billing/get-aggregated-billing-history' },
  scope: 'All resources billed to the configured RunPod account. The current balance is independent of the selected dates.',
}
const configuration = ['RUNPOD_API_KEY']
const permissions = 'Use a RunPod API key with billing:read access.'
const usd = amount => ({ amount, currency: 'USD' })
const time = value => typeof value === 'string' ? Date.parse(value) : NaN

const readBilling = async (range, headers) => {
  const url = new URL('https://api.runpod.io/v2/billing')
  url.searchParams.set('startTime', new Date(range.startMs).toISOString())
  url.searchParams.set('endTime', new Date(range.endMs).toISOString())
  url.searchParams.set('bucketSize', 'day')
  const data = await requestJson(url, { headers })
  const query = data?.metadata?.query
  if (query && (time(query.startTime) !== range.startMs || time(query.endTime) !== range.endMs || query.bucketSize !== 'day')) {
    return { totals: [], history: [], incomplete: true }
  }

  // The account total is reported separately and remains useful even if daily records are missing.
  const total = numeric(data?.metadata?.totals?.totalAmount)
  const totals = total === null ? [] : [usd(total)]
  const records = Array.isArray(data?.records) ? data.records : []
  const count = data?.metadata?.recordCount
  let incomplete = !Array.isArray(data?.records) || (count != null && count !== records.length)
  const days = new Map()
  for (const row of records) {
    const start = time(row?.startTime)
    const amount = numeric(row?.totalAmount)
    if (amount === null || !Number.isFinite(start) || start < range.startMs || start >= range.endMs
      || start % 86400000 !== 0 || (row.endTime != null && time(row.endTime) !== start + 86400000)) {
      incomplete = true
      continue
    }
    const date = new Date(start).toISOString().slice(0, 10)
    if (days.has(date)) {
      incomplete = true
      continue
    }
    days.set(date, amount)
  }
  const history = [...days.keys()].sort().map(date => ({ date, ...usd(days.get(date)) }))
  if (!history.length && total !== 0) incomplete = true
  return { totals, history, incomplete }
}

const getRunPod = async (range, apiKey) => {
  if (typeof apiKey !== 'string' || !apiKey.trim()) return { ...base, ...unavailable('missing_credentials', permissions, configuration) }
  const headers = { Authorization: `Bearer ${apiKey.trim()}` }
  const [balance, billing] = await Promise.allSettled([
    requestJson('https://api.runpod.io/v2/billing/balance', { headers }),
    readBilling(range, headers),
  ])
  const denied = [balance, billing].some(result => result.reason?.usageStatus === 'missing_credentials')
  const amount = numeric(balance.value?.balanceAmount)
  const mode = balance.value?.billingMode
  const label = mode === 'PREPAID' ? 'Current prepaid balance' : mode === 'POSTPAID' ? 'Current postpaid balance' : 'Current balance'
  const balances = amount === null ? [] : [{ label, ...usd(amount) }]
  const { totals, history, incomplete } = billing.value || { totals: [], history: [] }
  const unknownMode = amount !== null && !['PREPAID', 'POSTPAID'].includes(mode)
  const status = balances.length && totals.length && !incomplete && !unknownMode ? 'available'
    : balances.length || totals.length || history.length ? 'partial' : denied ? 'missing_credentials' : 'unavailable'
  const message = [
    totals.length ? 'RunPod reported total charges for the selected UTC dates.' : 'Period spending unavailable.',
    incomplete && 'Daily billing history is incomplete.',
    amount === null && 'Current balance unavailable.',
    unknownMode && 'Billing mode unavailable.',
    mode === 'POSTPAID' && 'RunPod invoices this account for usage.',
    denied && permissions,
  ].filter(Boolean).join(' ')
  return { ...base, status, totals, history, balances, message, configuration: denied ? configuration : [] }
}

module.exports = { getRunPod }
