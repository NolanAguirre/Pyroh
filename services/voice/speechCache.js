const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash, randomUUID } = require('node:crypto')

const VOICE_CACHE_DIR = process.env.VOICE_CACHE_DIR

const createSpeechCache = () => {
  const configuredDir = (VOICE_CACHE_DIR || '').trim()
  const directory = configuredDir
    ? path.resolve(configuredDir.startsWith('~/') ? path.join(os.homedir(), configuredDir.slice(2)) : configuredDir)
    : path.join(os.homedir(), '.harness', 'voice-cache')

  const keyFor = text => createHash('sha256').update(text, 'utf8').digest('hex')

  const read = async key => {
    try {
      const audio = await fs.readFile(path.join(directory, `${key}.wav`))
      return audio.length ? audio : null
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Speech cache read failed', error.code)
      return null
    }
  }

  const write = async (key, audio) => {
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
