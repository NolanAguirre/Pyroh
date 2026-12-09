const speechCache = require('../speechCache')
const { applyPronunciation } = require('../../wavenet/pronunciation')
const createCachedMetadata = require('./cachedMetadata')

const MAX_AUDIO_BYTES = 32 * 1024 * 1024
const MAX_ERROR_BYTES = 16384

const readProviderError = async (response, signal) => {
  if (!response.headers.get('content-type')?.includes('application/json') || !response.body) {
    await response.body?.cancel()
    return ''
  }
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_ERROR_BYTES) {
        await reader.cancel()
        return ''
      }
      chunks.push(Buffer.from(value))
    }
    const body = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
    return typeof body?.error === 'string' ? body.error.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 2200) : ''
  } catch (error) {
    signal.throwIfAborted()
    return ''
  } finally {
    reader.releaseLock()
  }
}

const providerError = (status, message, retryAfter = null) => {
  return Object.assign(new Error(message), { status, retryAfter })
}

const isWav = audio => {
  if (audio.length < 44 || audio.toString('ascii', 0, 4) !== 'RIFF' || audio.toString('ascii', 8, 12) !== 'WAVE') return false
  if (audio.readUInt32LE(4) + 8 !== audio.length) return false

  let offset = 12
  let blockAlign = 0
  let dataBytes = 0
  while (offset + 8 <= audio.length) {
    const name = audio.toString('ascii', offset, offset + 4)
    const size = audio.readUInt32LE(offset + 4)
    const start = offset + 8
    if (size > audio.length - start) return false
    if (name === 'fmt ') {
      if (blockAlign || size < 16 || audio.readUInt16LE(start) !== 1) return false
      const channels = audio.readUInt16LE(start + 2)
      const sampleRate = audio.readUInt32LE(start + 4)
      blockAlign = audio.readUInt16LE(start + 12)
      if (channels !== 1 || sampleRate === 0 || audio.readUInt16LE(start + 14) !== 16) return false
      if (blockAlign !== 2 || audio.readUInt32LE(start + 8) !== sampleRate * blockAlign) return false
    }
    if (name === 'data') {
      if (!blockAlign || size % blockAlign !== 0) return false
      dataBytes += size
    }
    offset = start + size + (size % 2)
  }
  return offset === audio.length && blockAlign === 2 && dataBytes > 0
}

const createHttpTts = ({ url, name, provider, defaultVoice = '', catalogTimeoutMs = 3000, exposeProviderErrors = false, wavenet = false, synthesisForVoice = voice => voice.synthesis }) => {
  const request = async (path, signal, options = {}) => {
    let response
    try {
      response = await fetch(`${url.replace(/\/$/, '')}/${path}`, { ...options, signal, redirect: 'error' })
    } catch (err) {
      if (signal.aborted) throw err
      throw providerError(503, `${name} engine is unavailable. Start the configured engine and try again`)
    }
    if (!response.ok) {
      const status = [400, 413, 415, 422, 429, 502, 503, 504].includes(response.status) ? response.status : 502
      const messages = {
        400: `${name} engine rejected the text, voice, or speed`,
        413: `${name} engine rejected the text or audio size`,
        415: `${name} engine rejected the request format`,
        422: `${name} engine rejected the request fields`,
        429: `${name} engine is busy. Try again shortly`,
        502: `${name} engine returned an invalid response`,
        503: `${name} engine is busy, loading, or unavailable. Try again shortly`,
        504: `${name} synthesis timed out. Try shorter text`,
      }
      const retryAfter = response.headers.get('retry-after')
      const detail = exposeProviderErrors ? await readProviderError(response, signal) : ''
      if (!exposeProviderErrors) await response.body?.cancel()
      signal.throwIfAborted()
      throw providerError(status, detail || messages[status], retryAfter)
    }
    return response
  }

  const isReady = createCachedMetadata(async signal => {
    const healthSignal = AbortSignal.any([signal, AbortSignal.timeout(500)])
    try {
      const response = await request('healthz', healthSignal)
      const health = await response.json()
      return health?.ready === true
    } catch (err) {
      if (signal.aborted) throw err
      return false
    }
  }, 5000)

  const readVoices = async signal => {
    const response = await request('voices', signal)
    const catalog = await response.json()
    if (catalog?.available === false) {
      throw providerError(503, `${name} voices are unavailable`, response.headers.get('retry-after'))
    }
    if (catalog?.available !== true || !Array.isArray(catalog.voices) || !catalog.voices.length ||
      !catalog.voices.every(voice => voice && typeof voice.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(voice.id) && typeof voice.label === 'string') ||
      !catalog.voices.some(voice => voice.id === catalog.defaultVoice)) {
      throw providerError(502, `${name} engine returned invalid voice metadata`)
    }
    return {
      available: true,
      defaultVoice: catalog.voices.some(voice => voice.id === defaultVoice) ? defaultVoice : catalog.defaultVoice,
      voices: catalog.voices.map(({ id, label, synthesis }) => ({ id, label, speakers: [], synthesis })),
    }
  }

  const listVoices = createCachedMetadata(async signal => {
    const catalogSignal = catalogTimeoutMs == null ? signal : AbortSignal.any([signal, AbortSignal.timeout(catalogTimeoutMs)])
    try {
      return await readVoices(catalogSignal)
    } catch (err) {
      if (!signal.aborted && catalogSignal.aborted) {
        throw providerError(504, `${name} voice request timed out`)
      }
      throw err
    }
  })

  const synthesize = async (text, signal, speed = 1, voice = '', speakerId = '', options = {}) => {
    const catalog = await listVoices(signal)
    // Saved voice IDs from another provider use this catalog default.
    const selected = catalog.voices.find(item => item.id === voice) || catalog.voices.find(item => item.id === catalog.defaultVoice)
    const requestBody = { text, voice: selected.id, speed, ...(wavenet ? { pitch: options.pitch ?? 0, pronunciationDictionary: options.pronunciationDictionary ?? [] } : {}) }
    const synthesis = synthesisForVoice(selected)
    // Older engines without effective settings remain usable but cannot safely share cached WAVs.
    const cacheKey = synthesis ? speechCache.keyFor({
      provider, engine: url, synthesis, format: 'wav-pcm16-mono',
      text: wavenet ? applyPronunciation(text, requestBody.pronunciationDictionary).trim() : text,
      voice: requestBody.voice, speed: requestBody.speed,
      ...(wavenet ? { pitch: requestBody.pitch } : {}),
    }) : null
    const cachedAudio = cacheKey ? await speechCache.read(cacheKey) : null
    signal.throwIfAborted()
    if (cachedAudio) return cachedAudio
    const response = await request('synthesize', signal, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    })
    if (!response.body) throw providerError(502, `${name} engine returned no audio`)
    if (Number(response.headers.get('content-length')) > MAX_AUDIO_BYTES) {
      await response.body.cancel()
      throw providerError(502, `${name} audio exceeds the 32 MiB limit. Use shorter text`)
    }

    const reader = response.body.getReader()
    const chunks = []
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > MAX_AUDIO_BYTES) {
          await reader.cancel()
          throw providerError(502, `${name} audio exceeds the 32 MiB limit. Use shorter text`)
        }
        chunks.push(Buffer.from(value))
      }
    } finally {
      reader.releaseLock()
    }

    const audio = Buffer.concat(chunks, size)
    if (!isWav(audio)) throw providerError(502, `${name} engine returned invalid 16-bit PCM mono WAV audio`)
    signal.throwIfAborted()
    if (cacheKey) await speechCache.write(cacheKey, audio)
    return audio
  }

  return { synthesize, listVoices, isReady }
}

module.exports = createHttpTts
