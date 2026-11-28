const MAX_AUDIO_BYTES = 32 * 1024 * 1024

const audioError = message => Object.assign(new Error(message), { status: 502 })

const readPcm = audio => {
  if (!Buffer.isBuffer(audio) || audio.length < 44 || audio.length > MAX_AUDIO_BYTES ||
    audio.toString('ascii', 0, 4) !== 'RIFF' || audio.toString('ascii', 8, 12) !== 'WAVE' ||
    audio.readUInt32LE(4) + 8 !== audio.length) {
    throw audioError('Speech engine returned an invalid or oversized PCM WAV')
  }
  let offset = 12
  let format = null
  const parts = []
  let length = 0
  while (offset + 8 <= audio.length) {
    const name = audio.toString('ascii', offset, offset + 4)
    const size = audio.readUInt32LE(offset + 4)
    const start = offset + 8
    const end = start + size
    if (end + size % 2 > audio.length) throw audioError('Speech engine returned a truncated PCM WAV')
    if (name === 'fmt ') {
      if (format || size < 16) throw audioError('Speech engine returned an invalid PCM WAV format')
      format = audio.subarray(start, start + 16)
    }
    if (name === 'data') {
      if (parts.length >= 1024) throw audioError('Speech engine returned too many PCM data chunks')
      parts.push(audio.subarray(start, end))
      length += size
    }
    offset = end + size % 2
  }
  if (offset !== audio.length || !format || !length) throw audioError('Speech engine returned an incomplete PCM WAV')
  const channels = format.readUInt16LE(2)
  const sampleRate = format.readUInt32LE(4)
  const blockAlign = format.readUInt16LE(12)
  if (format.readUInt16LE(0) !== 1 || ![1, 2].includes(channels) || !sampleRate ||
    format.readUInt16LE(14) !== 16 || blockAlign !== channels * 2 ||
    format.readUInt32LE(8) !== sampleRate * blockAlign || parts.some(part => part.length % blockAlign)) {
    throw audioError('Aligned speech requires 16-bit PCM mono or stereo WAV audio')
  }
  return { format, parts, length, sampleRate, blockAlign }
}

const speechBounds = pcm => {
  const windowFrames = Math.max(1, Math.round(pcm.sampleRate * 0.01))
  const channels = pcm.blockAlign / 2
  const windows = []
  let frames = 0
  let count = 0
  let energy = 0
  let peakEnergy = 0
  const appendWindow = () => {
    const meanEnergy = energy / (count * channels)
    windows.push({ start: frames - count, end: frames, energy: meanEnergy })
    peakEnergy = Math.max(peakEnergy, meanEnergy)
    count = 0
    energy = 0
  }
  for (const part of pcm.parts) {
    for (let offset = 0; offset < part.length; offset += pcm.blockAlign) {
      for (let channel = 0; channel < channels; channel += 1) {
        const sample = part.readInt16LE(offset + channel * 2)
        energy += sample * sample
      }
      frames += 1
      count += 1
      if (count === windowFrames) appendWindow()
    }
  }
  if (count) appendWindow()
  // Ignore quiet padding, retaining a window on either side for soft consonants.
  const threshold = Math.max(16 * 16, peakEnergy * 0.02 * 0.02)
  let first = null
  let last = null
  for (const window of windows) {
    if (window.energy < threshold) continue
    if (first === null) first = window.start
    last = window.end
  }
  return {
    startTime: first === null ? 0 : Math.max(0, first - windowFrames) / pcm.sampleRate,
    endTime: last === null ? frames / pcm.sampleRate : Math.min(frames, last + windowFrames) / pcm.sampleRate,
  }
}

const createSpeechAudio = () => {
  let format = null
  let sampleRate = 0
  let frames = 0
  let length = 0
  const parts = []

  const append = audio => {
    const pcm = readPcm(audio)
    if (format && !format.equals(pcm.format)) {
      throw audioError('Speech engine changed PCM format between sentences. Retry with a consistent voice and provider')
    }
    if (length + pcm.length + 44 > MAX_AUDIO_BYTES) {
      throw Object.assign(new Error('Aligned audio exceeds the 32 MiB WAV limit. Send shorter text'), { status: 413 })
    }
    format = Buffer.from(pcm.format)
    sampleRate = pcm.sampleRate
    const startTime = frames / sampleRate
    const speech = speechBounds(pcm)
    frames += pcm.length / pcm.blockAlign
    length += pcm.length
    // Retain only PCM bytes, not potentially large ancillary WAV chunks.
    for (const part of pcm.parts) parts.push(Buffer.from(part))
    return {
      startTime,
      endTime: frames / sampleRate,
      speechStartTime: startTime + speech.startTime,
      speechEndTime: startTime + speech.endTime,
    }
  }

  const finish = () => {
    if (!format || !frames) throw audioError('Speech engine returned no aligned audio')
    const header = Buffer.alloc(44)
    header.write('RIFF', 0)
    header.writeUInt32LE(length + 36, 4)
    header.write('WAVEfmt ', 8)
    header.writeUInt32LE(16, 16)
    format.copy(header, 20)
    header.write('data', 36)
    header.writeUInt32LE(length, 40)
    return { audio: Buffer.concat([header, ...parts], length + 44).toString('base64'), mimeType: 'audio/wav', duration: frames / sampleRate }
  }

  return { append, finish }
}

module.exports = createSpeechAudio
