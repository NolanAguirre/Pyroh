const invalid = () => {
  throw new Error('invalid_observation')
}

export const timestamp = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value)) return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  const iso = new Date(ms).toISOString()
  return iso.slice(0, 19) === value.slice(0, 19) ? iso : null
}

export const interval = input => {
  const start = timestamp(input?.start)
  const end = timestamp(input?.end)
  return start && end && start < end ? Object.freeze({ start, end }) : null
}

const costOf = cost => {
  if (cost == null) return null
  const { amount, currency } = cost
  if (!Number.isFinite(amount) || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) invalid()
  return { amount, currency }
}

// A reporting account identifies the reader, not necessarily the owner of
// historical usage. Only an explicitly attributed account or internal shared
// pool may be counted as such. Never copy provider payloads or external IDs.
export const observation = (row, { connection, binding, metric, range }) => {
  const period = interval(row)
  const observedAt = timestamp(row?.observedAt)
  if (!period || !observedAt || period.end <= range.start || period.start >= range.end) invalid()
  const { availability, value = null, attribution } = row
  const cost = costOf(row.cost)
  if (availability === 'available' || availability === 'partial') {
    if (value === null ? !cost : !Number.isFinite(value)) invalid()
  } else if (!['unknown', 'unavailable', 'unsupported'].includes(availability) || value !== null || cost) invalid()

  const accountId = attribution?.accountId ?? null
  const poolId = attribution?.poolId ?? null
  if (accountId !== null && accountId !== binding.accountId) invalid()
  if (poolId !== null && (typeof poolId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(poolId))) invalid()

  return {
    provider: connection.provider,
    source: connection.usage.source,
    scope: connection.usage.scope,
    retrievedWith: binding,
    attribution: { accountId, poolId },
    ...period,
    observedAt,
    metric: metric.metric,
    unit: metric.unit,
    availability,
    value,
    cost
  }
}
