import { interval, observation } from './observations.js'

const maxPages = 50
const maxRows = 5000

const page = (result, context, remaining) => {
  const { observations, nextCursor = null } = result
  if (!Array.isArray(observations)) return { status: 'provider_error' }
  if (observations.length > remaining) return { status: 'pagination_limit' }
  if (nextCursor !== null && (typeof nextCursor !== 'string' || !nextCursor || nextCursor.length > 4096)) {
    return { status: 'provider_error' }
  }
  return {
    status: 'ok',
    rows: Array.from(observations, row => observation(row, context)),
    nextCursor
  }
}

// Cursors are private to one read. Never publish partial totals after an
// error, revoked grant, repeated cursor or exhausted page budget.
export const readUsage = async (adapter, binding, request) => {
  const { connection, run, readPage } = adapter
  if (!readPage) return { status: 'unsupported' }
  const metric = connection.usage.metrics.find(item => item.metric === request?.metric)
  if (!metric) return { status: 'unsupported_metric' }
  const range = interval(request)
  if (!range) return { status: 'invalid_request' }

  const deadline = performance.now() + 30000
  const observations = []
  const seen = new Set()
  let cursor = null
  while (seen.size < maxPages && observations.length < maxRows) {
    if (seen.has(cursor)) return { status: 'pagination_cycle' }
    seen.add(cursor)
    const context = { connection, binding, metric, range, cursor }
    const decode = result => page(result, context, maxRows - observations.length)
    const result = await run(readPage, context, decode, deadline)
    if (result.status !== 'ok') return result
    observations.push(...result.rows)
    cursor = result.nextCursor
    if (cursor === null) return { status: 'ok', observations }
  }
  return { status: 'pagination_limit' }
}
