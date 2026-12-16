const fs = require('node:fs/promises')
const path = require('node:path')

const CACHE_WAV = /^(?:wav-v2-)?[0-9a-f]{64}\.wav$/
const DAY_MS = 24 * 60 * 60 * 1000

const prune = async (directory, maxAgeDays) => {
  const days = String(maxAgeDays).trim()
  const maxAgeMs = Number(days) * DAY_MS
  if (!/^\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(days) || !Number.isFinite(maxAgeMs) || maxAgeMs <= 0) {
    throw new Error('VOICE_CACHE_MAX_AGE_DAYS must be a positive finite number of days')
  }

  const cutoff = Date.now() - maxAgeMs
  let names
  try {
    const cache = await fs.lstat(directory)
    if (cache.isSymbolicLink()) return
    names = await fs.readdir(directory)
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }

  for (const name of names) {
    if (!CACHE_WAV.test(name)) continue

    const file = path.join(directory, name)
    try {
      const stat = await fs.lstat(file)
      if (stat.isFile() && stat.mtimeMs < cutoff) await fs.unlink(file)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
}

module.exports = prune
