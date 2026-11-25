const fs = require('fs')
const os = require('os')
const path = require('path')
const config = require('../config')
const { createTransport } = require('../agents/providers/codexTransport')
const { cached, digest } = require('./cache')
const { nonnegative, numeric, timestamp, unavailable, failure } = require('./common')

const CODEX_HOME = process.env.CODEX_HOME
const source = { label: 'Codex account/rateLimits/read', url: 'https://learn.chatgpt.com/docs/app-server#6-rate-limits-chatgpt' }
const authScope = () => {
  const home = config.codexHome || CODEX_HOME || path.join(os.homedir(), '.codex')
  let revision = null
  try {
    const stat = fs.statSync(path.join(home, 'auth.json'))
    revision = [stat.ino, stat.mtimeMs, stat.size]
  } catch { /* Keychain-backed auth does not have an auth.json. */ }
  return digest([home, revision, config.codexBin, Boolean(config.codexApiKey)])
}

const normalizeLimits = payload => {
  const byId = payload?.rateLimitsByLimitId
  const buckets = byId && typeof byId === 'object' && Object.keys(byId).length
    ? Object.entries(byId).map(([id, bucket]) => ({ ...bucket, limitId: bucket.limitId || id }))
    : payload?.rateLimits ? [payload.rateLimits] : []
  const windows = []
  const balances = []
  for (const [index, bucket] of buckets.entries()) {
    const id = bucket.limitId || `bucket-${index}`
    const label = bucket.limitName || id
    for (const name of ['primary', 'secondary']) {
      const window = bucket[name]
      if (!window || typeof window !== 'object') continue
      const usedPercent = nonnegative(window.usedPercent)
      windows.push({ id: `${id}:${name}`, label: `${label} · ${name}`,
        usedPercent, remainingPercent: usedPercent === null ? null : Math.max(0, 100 - usedPercent),
        windowMinutes: nonnegative(window.windowDurationMins), resetsAt: timestamp(window.resetsAt) })
    }
  }
  // Model buckets can share the same workspace credit pool. Display it once.
  const credits = payload?.rateLimits?.credits || buckets.find(bucket => bucket.credits)?.credits
  const balance = numeric(credits?.balance)
  if (balance !== null) balances.push({ label: 'Workspace credits reported by Codex', amount: balance, currency: null, unit: 'credits' })
  return { windows, balances }
}

const read = async () => {
  if (config.codexApiKey) return unavailable('unsupported', 'Codex is configured for API-key billing. Subscription limits are unavailable. See OpenAI API spending for the configured billing organization.')
  const env = { ...process.env }
  if (config.codexHome) env.CODEX_HOME = config.codexHome
  for (const key of ['HARNESS_CODEX_API_KEY', 'CODEX_API_KEY', 'OPENAI_API_KEY', 'OPENAI_ADMIN_KEY', 'ANTHROPIC_ADMIN_API_KEY', 'CURSOR_ADMIN_API_KEY', 'XAI_MANAGEMENT_API_KEY']) delete env[key]
  const transport = createTransport({ binary: config.codexBin, env, timeoutMs: 12000, quiet: true,
    onNotification: () => {}, onFailure: () => {}, onRequest: async () => ({}) })
  try {
    await transport.start()
    const auth = await transport.request('account/read', { refreshToken: false })
    if (!auth.account) throw failure('missing_credentials', 'Codex is not signed in. Use the existing Codex login for this service account.')
    if (auth.account.type === 'apiKey') return unavailable('unsupported', 'This Codex account uses API billing. Subscription limits are unavailable.')
    let payload
    try { payload = await transport.request('account/rateLimits/read') }
    catch { throw failure('unavailable', 'Codex could not return account limits. The installed app-server or signed-in account may not support this method.') }
    const limits = normalizeLimits(payload)
    let history = []
    let historyMessage = 'Historical token activity is unavailable from this app-server/account. Allowance totals cannot be reconstructed.'
    try {
      const activity = await transport.request('account/usage/read')
      if (Array.isArray(activity.dailyUsageBuckets)) {
        history = activity.dailyUsageBuckets.filter(row => /^\d{4}-\d{2}-\d{2}$/.test(row.startDate || '') && nonnegative(row.tokens) !== null)
          .map(row => ({ date: row.startDate, tokens: row.tokens }))
        historyMessage = 'Reported daily token activity from account/usage/read. Tokens are activity, not subscription allowance or money. Unreported dates are unknown.'
      }
    } catch { /* Older app-servers do not expose token activity history. */ }
    return { ...limits, status: limits.windows.length || limits.balances.length ? 'available' : 'unavailable',
      message: 'Limits reported for the signed-in Codex account. Any shared ChatGPT/Codex pool appears here once. Separate ChatGPT product limits are not inferred. Workspace credits are not OpenAI API dollars.',
      history, historyMessage }
  } finally {
    await transport.close()
  }
}

const getCodex = async refresh => ({ id: 'codex', label: 'Codex / shared ChatGPT pool', source,
  ...await cached({ id: 'codex-subscription', scope: authScope(), ttl: 60000, refresh, load: read }) })

module.exports = { getCodex }
