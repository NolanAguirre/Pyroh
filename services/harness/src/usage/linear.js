const { failure, number, requestJson, unavailable } = require('./common')

const spendQuery = `
  query Spending($start: DateTime!, $end: DateTime!) {
    usageSpend(startsAt: $start, endsAt: $end, interval: day, timeZone: "UTC", first: 100) {
      totalAmountUsd
      nodes { startsAt amountUsd }
    }
  }`

const queryLinear = async (key, query, variables) => {
  const response = await requestJson('https://api.linear.app/graphql', {
    method: 'POST',
    headers: { Authorization: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  })
  if (response?.errors?.length || !response?.data) {
    throw failure('missing_credentials', 'Check Linear admin and workspace billing permissions.')
  }
  return response.data
}

// Linear accepts up to 100 days per query. Ungrouped daily rows fit in a single page.
const getSpending = async (key, range) => {
  const chunks = []
  const limit = 100 * 86400000
  for (let start = range.startMs; start < range.endMs; start += limit) {
    chunks.push(queryLinear(key, spendQuery, {
      start: new Date(start).toISOString(),
      end: new Date(Math.min(start + limit, range.endMs)).toISOString(),
    }))
  }
  const history = []
  let amount = 0
  for (const { usageSpend } of await Promise.all(chunks)) {
    if (number(usageSpend?.totalAmountUsd) === null) throw failure('unavailable', 'Linear did not report spending.')
    amount += usageSpend.totalAmountUsd
    for (const row of usageSpend.nodes || []) {
      if (number(row?.amountUsd) === null || !Number.isFinite(Date.parse(row.startsAt))) continue
      history.push({ date: new Date(row.startsAt).toISOString().slice(0, 10), amount: row.amountUsd, currency: 'USD' })
    }
  }
  return { totals: [{ amount, currency: 'USD' }], history }
}

const getLinear = async (range, key) => {
  const card = {
    id: 'linear-ai', label: 'Linear AI', scope: 'Workspace AI features only. Pending charges are excluded.',
    source: { label: 'Linear AI credits and spend', url: 'https://linear.app/developers/ai-credits-and-spend' },
  }
  const [credit, spend] = await Promise.allSettled([
    queryLinear(key, 'query Balance { usageCreditBalance { balanceUsd } }'),
    getSpending(key, range),
  ])
  const balance = number(credit.value?.usageCreditBalance?.balanceUsd)
  if (balance === null && !spend.value) {
    if ([credit, spend].some(result => result.reason?.usageStatus === 'missing_credentials')) {
      return { ...card, ...unavailable('missing_credentials', 'Check LINEAR_BILLING_API_KEY and workspace billing permissions.') }
    }
    throw failure('unavailable', 'Linear AI billing is temporarily unavailable.')
  }
  return {
    ...card, ...spend.value,
    status: balance !== null && spend.value ? 'available' : 'partial',
    balances: balance === null ? [] : [{ label: 'Unrestricted credits', amount: balance, currency: 'USD' }],
    message: balance === null ? 'Balance unavailable.' : !spend.value ? 'Spending history unavailable.' : undefined,
  }
}

module.exports = { getLinear }
