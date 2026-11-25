const fs = require('fs')
const os = require('os')
const path = require('path')
const config = require('../config')
const { createDriver } = require('../agents/providers/claude')
const { cached, digest } = require('./cache')
const { nonnegative, unavailable } = require('./common')

const CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY
const ANTHROPIC_BASE_URL = process.env.ANTHROPIC_BASE_URL
const CLAUDE_CODE_OAUTH_TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN
const CLAUDE_CODE_USE_BEDROCK = process.env.CLAUDE_CODE_USE_BEDROCK
const CLAUDE_CODE_USE_VERTEX = process.env.CLAUDE_CODE_USE_VERTEX
const source = { label: 'Claude Agent SDK · structured /usage (experimental)', url: 'https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md' }
const definitions = [
  ['five_hour', 'Session', 300],
  ['seven_day', 'Weekly · all models', 10080],
  ['seven_day_oauth_apps', 'Weekly · OAuth apps', 10080],
  ['seven_day_opus', 'Weekly · Opus', 10080],
  ['seven_day_sonnet', 'Weekly · Sonnet', 10080],
]
const reset = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null
const windowRow = (id, label, windowMinutes, row) => {
  const usedPercent = nonnegative(row.utilization)
  return { id, label, windowMinutes, usedPercent,
    remainingPercent: usedPercent === null ? null : Math.max(0, 100 - usedPercent), resetsAt: reset(row.resets_at) }
}

const read = async () => {
  const driver = createDriver()
  let payload
  try { payload = await driver.readUsage() } finally { await driver.close() }
  if (payload?.unsupported) return unavailable('unsupported', 'The installed Claude SDK does not expose structured plan usage. Upgrade compatibility is feature detected.')
  if (!payload?.rate_limits_available || !payload.rate_limits) return unavailable('unavailable',
    'Claude plan limits were not returned. They require a claude.ai login with profile scope. API-key, Bedrock and Vertex sessions do not provide subscription allowance.')
  const limits = payload.rate_limits
  const windows = definitions.filter(([key]) => limits[key] && typeof limits[key] === 'object')
    .map(([key, label, minutes]) => windowRow(key, label, minutes, limits[key]))
  if (Array.isArray(limits.model_scoped)) {
    for (const [index, row] of limits.model_scoped.entries()) {
      if (typeof row.display_name !== 'string') continue
      // Legacy named model windows and model_scoped can describe the same pool.
      if (['opus', 'sonnet'].some(name => row.display_name.toLowerCase() === name && limits[`seven_day_${name}`])) continue
      windows.push(windowRow(`model-${index}`, `Weekly · ${row.display_name}`, 10080, row))
    }
  }
  const balances = []
  const extra = limits.extra_usage
  if (extra?.is_enabled) {
    const currency = typeof extra.currency === 'string' && /^[A-Za-z]{3}$/.test(extra.currency) ? extra.currency.toUpperCase() : null
    const exponent = currency ? new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits : null
    for (const [field, label] of [['monthly_limit', 'Monthly extra-usage budget (not provider credit)'], ['used_credits', 'Extra-usage spending this billing period']]) {
      const value = nonnegative(extra[field])
      if (value !== null) balances.push({ label, amount: exponent === null ? value : value / 10 ** exponent, currency,
        ...(exponent === null ? { unit: 'minor units (currency not reported)' } : {}) })
    }
  }
  return { status: windows.length || balances.length ? 'available' : 'unavailable', windows, balances, history: [],
    message: 'Plan windows reported by the existing Claude login. Experimental SDK data may change. Session API-equivalent costs are excluded. Extra-usage budgets are spending limits, not prepaid credit.',
    historyMessage: 'Historical subscription allowance is not reported by this source.' }
}

const getClaude = async refresh => {
  const home = CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  let revision = null
  try {
    const stat = fs.statSync(path.join(home, '.credentials.json'))
    revision = [stat.ino, stat.mtimeMs, stat.size]
  } catch { /* Keychain-backed login has no credential file. */ }
  const scope = digest([config.claudeBin, home, revision, ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL, CLAUDE_CODE_OAUTH_TOKEN, CLAUDE_CODE_USE_BEDROCK, CLAUDE_CODE_USE_VERTEX])
  return { id: 'claude', label: 'Claude subscription', source,
    ...await cached({ id: 'claude-subscription', scope, ttl: 60000, refresh, load: read }) }
}

module.exports = { getClaude }
