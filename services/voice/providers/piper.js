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

const createPiper = ({ url, defaultVoice = '' }) => {
  let catalog = null
  let catalogExpires = 0

  const listVoices = async () => {
    if (catalog && Date.now() < catalogExpires) return catalog
    const signal = AbortSignal.timeout(3000)
    const read = async path => {
      const response = await fetch(new URL(path, url), { signal, redirect: 'error' })
      if (!response.ok) {
        await response.body?.cancel()
        throw providerError(503, 'Installed voices are unavailable')
      }
      return response.json()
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
        return { id, label: voiceLabel(id, value), speakers }
      })
      .sort((a, b) => a.label.localeCompare(b.label))
    const currentDefault = info?.voice?.name || defaultVoice
    catalog = { available: true, defaultVoice: currentDefault, voices }
    catalogExpires = Date.now() + 30000
    return catalog
  }

  const selection = async (voice, speakerId) => {
    if (!voice && speakerId === '') return {}
    try {
      const available = await listVoices()
      const selected = available.voices.find(item => item.id === (voice || available.defaultVoice))
      if (!selected) return {}
      return {
        ...(voice ? { voice: selected.id } : {}),
        ...(selected.speakers.some(speaker => speaker.id === speakerId) ? { speaker_id: speakerId } : {}),
      }
    } catch {
      return {}
    }
  }

  const synthesize = async (text, signal, speed = 1, voice = '', speakerId = '') => {
    const chosen = await selection(voice, speakerId)
    let response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, length_scale: 1 / speed, ...chosen }),
        redirect: 'error',
        signal,
      })
    } catch (err) {
      if (signal.aborted) throw err
      throw providerError(503, 'Local Piper engine is unavailable. Start Piper and try again')
    }

    if (!response.ok) {
      await response.body?.cancel()
      throw providerError(502, 'Local Piper engine could not synthesize speech')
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
    return audio
  }

  return { synthesize, listVoices }
}

module.exports = createPiper
module.exports.voiceLabel = voiceLabel
