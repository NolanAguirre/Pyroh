const speechCache = require('../speechCache')
const createCachedMetadata = require('./cachedMetadata')

const MAX_AUDIO_BYTES = 32 * 1024 * 1024

const providerError = (status, message) => {
  return Object.assign(new Error(message), { status })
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
      if (size < 16 || audio.readUInt16LE(start) !== 1) return false
      const channels = audio.readUInt16LE(start + 2)
      const sampleRate = audio.readUInt32LE(start + 4)
      blockAlign = audio.readUInt16LE(start + 12)
      if (channels < 1 || channels > 2 || sampleRate === 0 || audio.readUInt16LE(start + 14) !== 16) return false
      if (blockAlign !== channels * 2 || audio.readUInt32LE(start + 8) !== sampleRate * blockAlign) return false
    }
    if (name === 'data') dataBytes += size
    offset = start + size + (size % 2)
  }
  return offset === audio.length && blockAlign > 0 && dataBytes > 0 && dataBytes % blockAlign === 0
}

const voiceLabel = (id, metadata = {}) => {
  const [locale, name, quality] = id.split('-')
  const language = metadata.language || {}
  const title = (metadata.dataset || name || id).replace(/_/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase())
  const region = language.country_english || language.region
  const location = language.name_english ? `${language.name_english}${region ? ` (${region})` : ''}` : locale.replace(/_/g, '-')
  return [title, location, metadata.audio?.quality || quality].filter(Boolean).join(' · ')
}

const createPiper = ({ url, defaultVoice = '', available }) => {
  const id = 'piper'
  const listVoices = async (parentSignal, includeSynthesis = false) => {
    const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(3000)])
    const read = async path => {
      try {
        const response = await fetch(new URL(path, url), { signal, redirect: 'error' })
        if (!response.ok) {
          await response.body?.cancel()
          throw providerError(503, 'Local Piper voices are unavailable')
        }
        return await response.json()
      } catch (err) {
        if (parentSignal.aborted || err.status) throw err
        throw providerError(503, 'Local Piper voices are unavailable. Start Piper and try again')
      }
    }
    const [metadata, info] = await Promise.all([read('/voices'), read('/info').catch(() => null)])
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      throw providerError(502, 'Local Piper returned invalid voice metadata')
    }
    const voices = Object.entries(metadata)
      .filter(([id, value]) => /^[a-zA-Z0-9_-]{1,128}$/.test(id) && value && typeof value === 'object')
      .map(([id, value]) => {
        const count = Number.isSafeInteger(value.num_speakers) && value.num_speakers > 1 ? value.num_speakers : 0
        const names = new Map(Object.entries(value.speaker_id_map || {}).map(([name, speakerId]) => [speakerId, name]))
        const speakers = Array.from({ length: count }, (_, speakerId) => ({
          id: speakerId,
          label: names.has(speakerId) ? names.get(speakerId).replace(/_/g, ' ') : `Narrator ${speakerId + 1}`,
        }))
        return { id, label: voiceLabel(id, value), speakers, ...(includeSynthesis ? { synthesis: value } : {}) }
      })
      .sort((a, b) => a.label.localeCompare(b.label))
    if (!voices.length) throw providerError(503, 'Local Piper has no installed voices')
    const currentDefault = [defaultVoice, info?.voice?.name].find(id => voices.some(voice => voice.id === id)) || voices[0].id
    return { available: true, defaultVoice: currentDefault, voices }
  }

  const synthesisCatalog = createCachedMetadata(signal => listVoices(signal, true))

  const selection = async (voice, speakerId, signal) => {
    const available = await synthesisCatalog(signal)
    const savedVoice = available.voices.find(item => item.id === voice)
    const selected = savedVoice || available.voices.find(item => item.id === available.defaultVoice)
    // A speaker ID belongs to its voice. Discard it when replacing a saved Kokoro or missing voice.
    const keepSpeaker = (!voice || savedVoice) && selected.speakers.some(speaker => speaker.id === speakerId)
    const model = selected.synthesis
    const defaultSpeaker = selected.speakers.find(speaker => speaker.id === (model.default_speaker_id ?? 0))?.id ?? 0
    return {
      model,
      request: {
        voice: selected.id,
        speaker_id: keepSpeaker ? speakerId : defaultSpeaker,
        noise_scale: model.inference?.noise_scale ?? 0.667,
        noise_w_scale: model.inference?.noise_w ?? 0.8,
      },
    }
  }

  const synthesize = async (text, signal, speed = 1, voice = '', speakerId = '') => {
    const chosen = await selection(voice, speakerId, signal)
    // Send the same resolved speaker and inference settings that identify the cached recording.
    const requestBody = { text: text.trim(), length_scale: 1 / speed, ...chosen.request }
    const cacheKey = speechCache.keyFor({
      provider: id, engine: url, model: chosen.model, request: requestBody,
      format: 'wav-pcm16-mono', sentenceSilence: 0,
    })
    const cachedAudio = await speechCache.read(cacheKey)
    signal.throwIfAborted()
    if (cachedAudio) return cachedAudio
    let response
    try {
      response = await fetch(new URL('/synthesize', url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        redirect: 'error',
        signal,
      })
    } catch (err) {
      if (signal.aborted) throw err
      throw providerError(503, 'Local Piper engine is unavailable. Start Piper and try again')
    }

    if (!response.ok) {
      await response.body?.cancel()
      const status = [400, 413, 415, 422, 429, 502, 503, 504].includes(response.status) ? response.status : 502
      throw providerError(status, status >= 400 && status < 429
        ? 'Local Piper engine rejected the text, voice, speaker, or speed'
        : 'Local Piper engine could not synthesize speech')
    }
    if (!response.body) throw providerError(502, 'Local Piper engine returned no audio')
    if (Number(response.headers.get('content-length')) > MAX_AUDIO_BYTES) {
      await response.body.cancel()
      throw providerError(502, 'Local Piper audio exceeds the 32 MiB limit. Use shorter text')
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
          throw providerError(502, 'Local Piper audio exceeds the 32 MiB limit. Use shorter text')
        }
        chunks.push(Buffer.from(value))
      }
    } finally {
      reader.releaseLock()
    }

    const audio = Buffer.concat(chunks, size)
    // Piper 1.8.0 can label valid WAV as text/html. Inspect the body instead.
    if (!isWav(audio)) throw providerError(502, 'Local Piper engine returned invalid WAV audio')
    signal.throwIfAborted()
    await speechCache.write(cacheKey, audio)
    return audio
  }

  return { id, available, synthesize, listVoices }
}

module.exports = createPiper
module.exports.voiceLabel = voiceLabel
