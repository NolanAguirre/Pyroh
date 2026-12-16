const os = require('node:os')
const path = require('node:path')

const VOICE_CACHE_DIR = process.env.VOICE_CACHE_DIR

const configuredDir = (VOICE_CACHE_DIR || '').trim()
const directory = configuredDir
  ? path.resolve(configuredDir.startsWith('~/') ? path.join(os.homedir(), configuredDir.slice(2)) : configuredDir)
  : path.join(os.homedir(), '.harness', 'voice-cache')
