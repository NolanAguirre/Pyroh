// Short-term OpenAI speech provider, selected by OPENAI_TTS_ENABLED=true in place of the local and WaveNet engines.
const speechCache = require('../speechCache')
const { applyPronunciation } = require('../../wavenet/pronunciation')

const MAX_AUDIO_BYTES = 32 * 1024 * 1024
const SAMPLE_RATE = 24000
const BASE_VOICES = ['alloy', 'ash', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer']
const EXTRA_VOICES = ['ballad', 'cedar', 'marin', 'verse']

const providerError = (status, message, retryAfter = null) => {
  return Object.assign(new Error(message), { status, retryAfter })
}

// OpenAI streams WAV with placeholder sizes, so request raw PCM and write an exact header.
const pcmToWav = pcm => {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(pcm.length + 36, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(SAMPLE_RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm], pcm.length + 44)
}

// Settle with the shared request, or stop waiting when this caller aborts.
const untilAborted = (promise, signal) => new Promise((resolve, reject) => {
  const abort = () => reject(signal.reason)
  if (signal.aborted) return abort()
  signal.addEventListener('abort', abort, { once: true })
  return promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
})

const createOpenai = ({ apiKey, model, defaultVoice = 'alloy', timeoutMs = 120000 }) => {
  const inflight = new Map()
  // tts-1 models have the base voices only.
  const ids = /^tts-1/.test(model) ? BASE_VOICES : [...BASE_VOICES, ...EXTRA_VOICES].sort()
  const voices = ids.map(id => ({ id, label: id[0].toUpperCase() + id.slice(1), speakers: [] }))
  const catalog = { available: true, defaultVoice: ids.includes(defaultVoice) ? defaultVoice : 'alloy', voices }

  const listVoices = async signal => {
    signal.throwIfAborted()
    return catalog
  }

  const synthesize = async (text, signal, speed = 1, voice = '', speakerId = '', options = {}) => {
    // Saved voice IDs from another provider use the default voice.
    const selected = ids.includes(voice) ? voice : catalog.defaultVoice
    const input = applyPronunciation(text, options.pronunciationDictionary ?? []).trim()
    const cacheKey = speechCache.keyFor({
      provider: 'openai', model, voice: selected, speed, text: input, format: 'wav-pcm16-mono', sampleRate: SAMPLE_RATE,
    })
    const cachedAudio = await speechCache.read(cacheKey)
    signal.throwIfAborted()
    if (cachedAudio) return cachedAudio
    // Read-ahead and the page request share one OpenAI call, which outlives either caller to fill the cache.
    let pending = inflight.get(cacheKey)
    if (!pending) {
      pending = request(input, selected, speed, cacheKey).finally(() => inflight.delete(cacheKey))
      pending.catch(() => {})
      inflight.set(cacheKey, pending)
    }
    return untilAborted(pending, signal)
  }

  const request = async (input, selected, speed, cacheKey) => {
    const signal = AbortSignal.timeout(timeoutMs)
    let response
    try {
      response = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, voice: selected, input, speed, response_format: 'pcm' }),
        signal,
        redirect: 'error',
      })
    } catch (err) {
      if (signal.aborted) throw providerError(504, 'OpenAI speech timed out. Try shorter text')
      throw providerError(503, 'Could not reach OpenAI speech. Try again shortly')
    }
    if (!response.ok) {
      const payload = await response.json().catch(() => null)
      if (response.status === 401) throw providerError(503, 'OpenAI rejected the speech API key. Update OPENAI_API_KEY for services/voice and restart the service')
      if (response.status === 403) throw providerError(503, 'OpenAI denied speech access. Check the API key permissions and speech model access')
      if (response.status === 404 || payload?.error?.code === 'model_not_found') {
        throw providerError(503, 'The speech model is unavailable. Check OPENAI_TTS_MODEL and model access for services/voice')
      }
      if (response.status === 429) {
        const quotaExceeded = payload?.error?.code === 'insufficient_quota' || payload?.error?.type === 'insufficient_quota'
        throw providerError(429, quotaExceeded
          ? 'OpenAI speech quota is exhausted. Check billing and usage limits for the API key project'
          : 'OpenAI speech is rate limited. Try again shortly', response.headers.get('retry-after'))
      }
      if (response.status === 400 || response.status === 422) throw providerError(400, 'OpenAI rejected the text, voice, or speed')
      if (response.status === 413) throw providerError(413, 'OpenAI rejected the text size. Use shorter text')
      throw providerError(502, 'OpenAI speech is unavailable. Try again shortly')
    }

    let pcm
    try {
      pcm = Buffer.from(await response.arrayBuffer())
    } catch (err) {
      throw providerError(signal.aborted ? 504 : 502, signal.aborted
        ? 'OpenAI speech timed out. Try shorter text'
        : 'OpenAI speech returned incomplete audio. Try again')
    }
    // Drop a trailing half sample so the WAV holds whole 16-bit frames.
    if (pcm.length % 2) pcm = pcm.subarray(0, pcm.length - 1)
    if (!pcm.length) throw providerError(502, 'OpenAI speech returned no audio')
    if (pcm.length + 44 > MAX_AUDIO_BYTES) throw providerError(502, 'OpenAI audio exceeds the 32 MiB limit. Use shorter text')
    const audio = pcmToWav(pcm)
    await speechCache.write(cacheKey, audio)
    return audio
  }

  // Sentences of a page are requested together, and the next page is read ahead.
  return { synthesize, listVoices, concurrency: 4 }
}

module.exports = createOpenai
