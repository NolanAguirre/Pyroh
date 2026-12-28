const { createHash } = require('node:crypto')
const { numeric, nonnegative, requestJson, unavailable } = require('./common')

const base = {
  id: 'hex', label: 'Hex API',
  source: { label: 'Hex API documentation', url: 'https://hexapi.io/docs' },
  scope: 'Current Hex account balances and lifetime spending in USD.',
}
const configuration = ['HEX_API_KEY']
const recent = new Map()

const readBalance = async apiKey => {
  let data
  try {
    data = await requestJson('https://api.hexapi.io/v1/user/balance', {
      headers: { Authorization: `Bearer ${apiKey}` },
    })
  } catch (error) {
    const result = error?.usageStatus === 'missing_credentials'
      ? unavailable('missing_credentials', 'Hex denied access. Check the API key.', configuration)
      : unavailable('unavailable', 'Could not read the Hex balance. Try again later.')
    return { ...base, ...result }
  }

  const balances = []
  const lifetime = []
  const available = numeric(data?.balance)
  const reserved = nonnegative(numeric(data?.reserved_balance))
  const used = nonnegative(numeric(data?.total_used))
  if (available !== null) balances.push({ label: 'Available balance', amount: available, currency: 'USD' })
  if (reserved !== null) balances.push({ label: 'Reserved balance', amount: reserved, currency: 'USD' })
  if (used !== null) lifetime.push({ label: 'Hex lifetime spending', amount: used, currency: 'USD' })
  if (!balances.length && !lifetime.length) return { ...base, ...unavailable('unavailable', 'Hex returned no usable balance or spending data.') }

  const complete = balances.length === 2 && lifetime.length === 1
  return { ...base, status: complete ? 'available' : 'partial', balances, lifetime, totals: [], history: [],
    message: `${complete ? '' : 'Some Hex account amounts were unavailable. '}Hex provides no daily history or spending for the selected dates.` }
}

// Share even failed requests across refreshes. Keep only a fingerprint and the normalized result.
const getHex = async apiKey => {
  const key = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (!key) return { ...base, ...unavailable('missing_credentials', 'Hex requires an API key.', configuration) }
  const fingerprint = createHash('sha256').update(key).digest('hex')
  const now = Date.now()
  for (const [id, entry] of recent) {
    if (entry.expiresAt <= now) recent.delete(id)
  }
  if (!recent.has(fingerprint)) recent.set(fingerprint, { expiresAt: now + 15000, result: readBalance(key) })
  return recent.get(fingerprint).result
}

module.exports = { getHex }
