const { applyPronunciation } = require('../wavenet/pronunciation')
const speechSegments = require('./speechSegments')
const createSpeechAudio = require('./speechAudio')

const alignedSpeech = async ({ source, tts, signal, speed, voice, speakerId, options }) => {
  const sentences = speechSegments(source)
  if (!sentences.length) throw Object.assign(new Error('text must contain spoken content'), { status: 400 })
  const spokenBytes = sentences.reduce((total, sentence) => total + Buffer.byteLength(
    options ? applyPronunciation(sentence.text, options.pronunciationDictionary) : sentence.text, 'utf8'
  ), 0)
  if (spokenBytes > 64000) {
    throw Object.assign(new Error('Pronunciation replacements exceed the 64000-byte speech limit. Use shorter text or replacements'), { status: 413 })
  }
  const audio = createSpeechAudio()
  const segments = []
  for (const sentence of sentences) {
    signal.throwIfAborted()
    const wav = await tts.synthesize(sentence.text, signal, speed, voice, speakerId, options)
    signal.throwIfAborted()
    const timing = audio.append(wav)
    segments.push({ start: sentence.start, end: sentence.end, ...timing })
  }
  signal.throwIfAborted()
  return { ...audio.finish(), segments }
}

module.exports = alignedSpeech
