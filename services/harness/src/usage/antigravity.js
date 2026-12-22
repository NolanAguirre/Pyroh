const { execFile } = require('node:child_process')
const os = require('node:os')
const { promisify } = require('node:util')
const config = require('../config')
const { cached } = require('./cache')
const { nonnegative, unavailable } = require('./common')

const run = promisify(execFile)
const source = { label: 'Antigravity CLI · agy usage', url: 'https://antigravity.google/docs/cli/commands/usage/' }
const name = value => typeof value === 'string' ? value.trim() : ''
const disabled = row => !row || row.disabled === true || row.enabled === false || row.is_enabled === false || name(row.status).toLowerCase() === 'disabled'

const quotaWindows = groups => {
  const windows = []
  for (const [groupIndex, group] of groups.entries()) {
    if (disabled(group) || !Array.isArray(group.buckets)) continue
    const groupName = name(group.name) || `Group ${groupIndex + 1}`
    for (const [index, bucket] of group.buckets.entries()) {
      if (disabled(bucket)) continue
      const fraction = nonnegative(bucket.remaining_fraction)
      const count = nonnegative(bucket.remaining_amount)
      const period = name(bucket.window)
      const limit = name(bucket.name) || name(bucket.id) || period || `Limit ${index + 1}`
      const label = [groupName, limit]
      if (period && !limit.toLowerCase().includes(period.toLowerCase())) label.push(period)
      const reset = Date.parse(name(bucket.reset_time))
      const row = { id: `${groupIndex}:${index}`, label: label.join(' · '),
        resetsAt: reset >= Date.UTC(1971, 0, 1) ? new Date(reset).toISOString() : null }
      if (fraction !== null && fraction <= 1) {
        const remainingPercent = fraction * 100
        windows.push({ ...row, remainingPercent, usedPercent: 100 - remainingPercent })
      } else if (bucket.remaining_fraction == null && Number.isSafeInteger(count)) {
        windows.push({ ...row, remainingAmount: count })
      }
    }
  }
  return windows
}

const read = async () => {
  let payload
  try {
    const command = run(config.googleBin, ['usage', '--json'], {
      timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024, windowsHide: true,
    })
    command.child.stdin?.end()
    const { stdout } = await command
    payload = JSON.parse(stdout)
  } catch (error) {
    if (error.code === 'ENOENT') return unavailable('unavailable', 'Antigravity CLI was not found. Install agy or set HARNESS_GOOGLE_BIN.')
    return unavailable('unavailable', 'Could not read Antigravity usage. Check the CLI version and sign-in, then try again.')
  }
  const groups = payload?.command?.data?.groups
  if (payload?.status !== 'SUCCESS' || payload.command?.name !== 'usage' || !Array.isArray(groups) || disabled(payload.command.data)) {
    return unavailable('unavailable', 'Antigravity did not return subscription usage. Check the CLI sign-in and account type.')
  }
  const windows = quotaWindows(groups)
  if (!windows.length) return unavailable('unavailable', 'Antigravity reported no subscription limits. API-key accounts may have no subscription quota.')
  return { status: 'available', windows }
}

const getAntigravity = async refresh => ({
  id: 'antigravity', label: 'Antigravity subscription', source,
  ...await cached({ id: 'antigravity-subscription', scope: [config.googleBin, os.homedir()], ttl: 60000, refresh, load: read }),
})

module.exports = { getAntigravity }
