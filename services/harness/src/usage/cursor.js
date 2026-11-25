const harnessConfig = require('../config')
const config = require('./config')
const { cached, digest } = require('./cache')
const { number, numeric, unavailable, failure, requestJson, sumMoney } = require('./common')

const source = { label: 'Cursor team usage events · chargedCents', url: 'https://cursor.com/docs/account/teams/admin-api#get-usage-events-data' }
const sdkSource = { label: 'Cursor Agent SDK · Agent.getUsage chargedCents', url: 'https://cursor.com/docs/api' }

const readTeam = async range => {
  const daily = new Map()
  const signal = AbortSignal.timeout(45000)
  let page = 1
  let more = true
  while (more) {
    const payload = await requestJson('https://api.cursor.com/teams/filtered-usage-events', {
      signal, method: 'POST', headers: { Authorization: `Basic ${Buffer.from(`${config.cursorKey}:`).toString('base64')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ startDate: range.startMs, endDate: Math.min(range.endMs, Date.now()) - 1, page, pageSize: 1000 }),
    })
    if (!Array.isArray(payload.usageEvents) || typeof payload.pagination?.hasNextPage !== 'boolean') throw failure('unavailable', 'Cursor returned an unsupported billing response.')
    if (payload.pagination.page !== undefined && payload.pagination.page !== page) throw failure('unavailable', 'Cursor billing pagination was incomplete.')
    for (const row of payload.usageEvents) {
      const at = numeric(row.timestamp)
      const amount = number(row.chargedCents)
      if (at === null || amount === null || !Number.isFinite(new Date(at).getTime())) throw failure('unavailable', 'Cursor omitted billed amounts or dates. A complete total is unavailable.')
      if (at < range.startMs || at >= range.endMs) throw failure('unavailable', 'Cursor returned billing events outside the requested range.')
      const date = new Date(at).toISOString().slice(0, 10)
      const label = row.product === 'grok-bot' ? 'Grok Bot billed by Cursor' : 'Cursor'
      const key = `${date}:${label}`
      const existing = daily.get(key)
      daily.set(key, { date, label, amount: (existing?.amount || 0) + amount / 100, currency: 'USD' })
    }
    more = payload.pagination.hasNextPage
    if (more && !payload.usageEvents.length) throw failure('unavailable', 'Cursor returned an empty intermediate billing page.')
    page += 1
  }
  const history = [...daily.values()].sort((a, b) => a.date.localeCompare(b.date))
  const details = [...new Set(history.map(row => row.label))].map(label => ({ label, ...sumMoney(history.filter(row => row.label === label))[0] }))
  return { status: history.length ? 'available' : 'unavailable', totals: sumMoney(history), history, details,
    scope: 'Entire configured Cursor team, including usage outside Harness',
    message: 'Actual reported charges, including Cursor fees. Included/credit-funded usage is not added as API-equivalent money. Events are aggregated hourly. Grok Bot billed by Cursor is part of this account, separate from xAI API billing. Credit balance is not reported.' }
}

const getRecentAgents = async refresh => {
  const sessions = require('../store/sessionIndex').query({ provider: 'cursor', includeArchived: true, orderBy: 'updatedAt', order: 'desc' })
  const ids = [...new Set(sessions.map(session => session.providerAgentId).filter(id => typeof id === 'string' && id))].slice(0, 10)
  const rows = await Promise.all(ids.map(id => cached({ id: 'cursor-agent-charge', scope: digest([id, harnessConfig.cursorApiKey]), refresh,
    load: async () => {
      const { Agent } = require('@cursor/sdk')
      let timer
      let payload
      try {
        payload = await Promise.race([
          Agent.getUsage(id, harnessConfig.cursorApiKey ? { apiKey: harnessConfig.cursorApiKey } : {}),
          new Promise((_, reject) => { timer = setTimeout(() => reject(failure('unavailable', 'Cursor agent usage timed out.')), 12000) }),
        ])
      } catch (err) {
        throw failure([401, 403].includes(err?.status) ? 'missing_credentials' : 'unavailable', 'Cursor agent billing is not available for this login or agent.')
      } finally { clearTimeout(timer) }
      const cents = number(payload?.cost?.chargedCents)
      if (cents === null) return unavailable('unavailable', 'Cursor has not reported a charge for this agent.')
      return { status: 'available', lifetime: [{ label: `Agent ${id}`, amount: cents / 100, currency: 'USD' }] }
    },
  })))
  const lifetime = rows.flatMap(row => (row.lifetime || []).map(value => ({ ...value,
    label: `${value.label} · fetched ${row.fetchedAt}${row.status === 'stale' ? ' (stale)' : ''}` })))
  return { status: lifetime.length ? 'partial' : 'unavailable', lifetime, totals: [], history: [],
    fetchedAt: rows.map(row => row.fetchedAt).filter(Boolean).sort()[0] || null,
    lastAttemptAt: new Date().toISOString(), staleAfterMs: 300000,
    scope: 'Up to 10 most recently updated local Cursor agents, deduplicated by provider agent ID',
    message: `Lifetime charges are available for ${lifetime.length} of ${ids.length} recent agents. These are not date-range totals and can include activity outside this machine. No timestamps accompany SDK charges, so they cannot be assigned to the selected dates. Account-wide date history needs a team admin key.`,
    configuration: ['CURSOR_ADMIN_API_KEY (optional, for team date-range spending)'] }
}

const getCursor = async (range, refresh) => {
  if (!config.cursorKey) return { id: 'cursor', label: 'Cursor · recent agent charges', source: sdkSource, ...await getRecentAgents(refresh) }
  return { id: 'cursor', label: 'Cursor team spending', source,
    ...await cached({ id: 'cursor-team', scope: digest(config.cursorKey), range, ttl: 3600000, refresh, load: () => readTeam(range) }) }
}

module.exports = { getCursor }
