const config = require('./config')

const splitText = text => {
  const chunks = []
  let remaining = text.trim()
  while (remaining.length) {
    let bytes = 0
    let end = 0
    let boundary = 0
    for (const character of remaining) {
      const size = Buffer.byteLength(character, 'utf8')
      if (bytes + size > 5000) break
      bytes += size
      end += character.length
      if (/\s|[.!?。！？]/u.test(character)) boundary = end
    }
    // Prefer a nearby word/sentence boundary without creating tiny chunks.
    const cut = end < remaining.length && boundary > end / 2 ? boundary : end
    chunks.push(remaining.slice(0, cut))
    remaining = remaining.slice(cut)
  }
  return chunks.filter(chunk => chunk.trim())
}

const readPcm = content => {
  if (typeof content === 'string' && content.length > Math.ceil(config.maxAudioBytes / 3) * 4) {
    throw new Error('WaveNet audio exceeds the output limit')
  }
  if (typeof content !== 'string' && !(content instanceof Uint8Array)) {
    throw new Error('WaveNet returned no audio')
  }
  const wav = Buffer.isBuffer(content) ? content : Buffer.from(content, typeof content === 'string' ? 'base64' : undefined)
  if (wav.length < 44 || wav.length > config.maxAudioBytes || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE' || wav.readUInt32LE(4) + 8 !== wav.length) {
    throw new Error('WaveNet returned an invalid WAV')
  }
  let offset = 12
  let format = null
  let pcm = null
  while (offset + 8 <= wav.length) {
    const kind = wav.toString('ascii', offset, offset + 4)
    const size = wav.readUInt32LE(offset + 4)
    const start = offset + 8
    const end = start + size
    if (end + (size % 2) > wav.length) throw new Error('WaveNet returned a truncated WAV')
    if (kind === 'fmt ') {
      if (format || size < 16) throw new Error('WaveNet returned an invalid WAV format')
      format = wav.subarray(start, start + 16)
    }
    if (kind === 'data') {
      if (pcm) throw new Error('WaveNet returned duplicate audio chunks')
      pcm = wav.subarray(start, end)
    }
    offset = end + (size % 2)
  }
  if (offset !== wav.length || !format || !pcm?.length || pcm.length % 2 || format.readUInt16LE(0) !== 1 || format.readUInt16LE(2) !== 1 || format.readUInt32LE(4) !== config.sampleRate || format.readUInt32LE(8) !== config.sampleRate * 2 || format.readUInt16LE(12) !== 2 || format.readUInt16LE(14) !== 16) {
    throw new Error('WaveNet must return nonempty mono 24 kHz PCM16 audio')
  }
  return pcm
}

const combinePcm = parts => {
  const length = parts.reduce((total, part) => total + part.length, 0)
  if (!length || length + 44 > config.maxAudioBytes) throw new Error('WaveNet audio exceeds the output limit')
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(length + 36, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(config.sampleRate, 24)
  header.writeUInt32LE(config.sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(length, 40)
  return Buffer.concat([header, ...parts], length + 44)
}

module.exports = { splitText, readPcm, combinePcm }
