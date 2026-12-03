const speechSegments = require('./speechSegments')
const createSpeechAudio = require('./speechAudio')
const createSpeechWords = require('./speechWords')

const alignedSpeech = async ({ source, tts, signal, speed, voice, speakerId, options }) => {
  const sentences = speechSegments(source).map(sentence => ({
    ...sentence,
    wordTiming: createSpeechWords(sentence, options?.pronunciationDictionary),
  }))
  if (!sentences.length) throw Object.assign(new Error('text must contain spoken content'), { status: 400 })
  const spokenBytes = sentences.reduce((total, sentence) => total + Buffer.byteLength(
    sentence.wordTiming.spokenText, 'utf8'
  ), 0)
  if (spokenBytes > 64000) {
    throw Object.assign(new Error('Pronunciation replacements exceed the 64000-byte speech limit. Use shorter text or replacements'), { status: 413 })
  }
  // Providers that allow it synthesize sentences side by side. Others keep one request at a time.
  const wavs = new Array(sentences.length)
  let next = 0
  const worker = async () => {
    while (next < sentences.length) {
      const index = next
      next += 1
      signal.throwIfAborted()
      wavs[index] = await tts.synthesize(sentences[index].text, signal, speed, voice, speakerId, options)
    }
  }
  await Promise.all(Array.from({ length: Math.min(tts.concurrency || 1, sentences.length) }, worker))
  signal.throwIfAborted()
  const audio = createSpeechAudio()
  const segments = []
  for (const [index, sentence] of sentences.entries()) {
    const timing = audio.append(wavs[index])
    segments.push({
      start: sentence.start,
      end: sentence.end,
      startTime: timing.startTime,
      endTime: timing.endTime,
      words: sentence.wordTiming.estimate(timing),
    })
  }
  signal.throwIfAborted()
  return { ...audio.finish(), segments, highlightExclusions: source.highlightExclusions || [], wordTiming: 'estimated' }
}

// Fill the provider cache for a page before the client requests it.
const warm = ({ source, tts, signal, speed, voice, speakerId, options }) => {
  for (const sentence of speechSegments(source)) {
    tts.synthesize(sentence.text, signal, speed, voice, speakerId, options).catch(() => {})
  }
}

module.exports = alignedSpeech
module.exports.warm = warm
