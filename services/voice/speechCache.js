const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash, randomUUID } = require('node:crypto')

const VOICE_CACHE_DIR = process.env.VOICE_CACHE_DIR
const MAX_MEMORY_BYTES = 32 * 1024 * 1024

const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
  }
  return value
}

const createSpeechCache = () => {
  const memory = new Map()
  let memoryBytes = 0
  const remember = (key, audio) => {
    if (audio.length > MAX_MEMORY_BYTES) return
    if (memory.has(key)) memoryBytes -= memory.get(key).length
    memory.delete(key)
    memory.set(key, audio)
    memoryBytes += audio.length
    while (memoryBytes > MAX_MEMORY_BYTES) {
      const oldest = memory.keys().next().value
      memoryBytes -= memory.get(oldest).length
      memory.delete(oldest)
    }
  }

  const configuredDir = (VOICE_CACHE_DIR || '').trim()
  const directory = configuredDir
    ? path.resolve(configuredDir.startsWith('~/') ? path.join(os.homedir(), configuredDir.slice(2)) : configuredDir)
    : path.join(os.homedir(), '.harness', 'voice-cache')

  const keyFor = settings => `wav-v2-${createHash('sha256').update(JSON.stringify(canonical(settings)), 'utf8').digest('hex')}`

  const read = async key => {
    if (memory.has(key)) {
      const audio = memory.get(key)
      remember(key, audio)
      return audio
    }
    try {
      const audio = await fs.readFile(path.join(directory, `${key}.wav`))
      if (audio.length) remember(key, audio)
      return audio.length ? audio : null
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Speech cache read failed', error.code)
      return null
    }
  }

  const write = async (key, audio) => {
    remember(key, audio)
    const temporary = path.join(directory, `${key}.${randomUUID()}.tmp`)
    try {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 })
      await fs.writeFile(temporary, audio, { flag: 'wx', mode: 0o600 })
      // Publish only complete recordings so readers never see a partial WAV.
      await fs.rename(temporary, path.join(directory, `${key}.wav`))
    } catch (error) {
      console.error('Speech cache write failed', error.code)
    } finally {
      await fs.rm(temporary, { force: true }).catch(error => console.error('Speech cache cleanup failed', error.code))
    }
  }

  return { keyFor, read, write }
}

module.exports = createSpeechCache()
