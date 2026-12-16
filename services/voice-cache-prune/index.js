const os = require('node:os')
const path = require('node:path')
const prune = require('./prune')

const VOICE_CACHE_DIR = process.env.VOICE_CACHE_DIR
const VOICE_CACHE_MAX_AGE_DAYS = process.env.VOICE_CACHE_MAX_AGE_DAYS ?? '30'

const configuredDir = (VOICE_CACHE_DIR || '').trim()
const directory = configuredDir
  ? path.resolve(configuredDir.startsWith('~/') ? path.join(os.homedir(), configuredDir.slice(2)) : configuredDir)
  : path.join(os.homedir(), '.harness', 'voice-cache')

const run = async () => {
  await prune(directory, VOICE_CACHE_MAX_AGE_DAYS)
}

run().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
