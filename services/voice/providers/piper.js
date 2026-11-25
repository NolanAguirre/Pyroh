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

const createPiper = ({ url }) => {
  const synthesize = async (text, signal, speed = 1) => {
    let response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, length_scale: 1 / speed }),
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

  return { synthesize }
}

module.exports = createPiper
