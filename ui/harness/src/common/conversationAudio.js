import { createSpeechQueue } from 'component-library'
import api from '../api'

const SILENCE_MS = 900
const PRE_ROLL_MS = 260
const ECHO_TAIL_MS = 250

const words = text => text.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') || ''

const isEcho = (text, playback) => {
  if (!playback || !text) return false
  const phrase = words(text)
  return phrase.length >= 12 && ` ${words(playback)} `.includes(` ${phrase} `)
}

// Keep a little audio from before detection so the first syllable survives.
// Each upload needs its own container header, including long-turn segments.
const wav = (frames, samples, rate) => {
  const header = new DataView(new ArrayBuffer(44))
  const label = (offset, value) => {
    Array.from(value).forEach((char, index) => header.setUint8(offset + index, char.charCodeAt(0)))
  }
  label(0, 'RIFF')
  header.setUint32(4, 36 + samples * 2, true)
  label(8, 'WAVEfmt ')
  header.setUint32(16, 16, true)
  header.setUint16(20, 1, true)
  header.setUint16(22, 1, true)
  header.setUint32(24, rate, true)
  header.setUint32(28, rate * 2, true)
  header.setUint16(32, 2, true)
  header.setUint16(34, 16, true)
  label(36, 'data')
  header.setUint32(40, samples * 2, true)
  return new Blob([header, ...frames], { type: 'audio/wav' })
}

const waitFor = async (promise, signal, ms, message) => {
  let timer
  let cancel
  const limit = new Promise((resolve, reject) => {
    cancel = () => reject(signal.reason)
    if (signal.aborted) return cancel()
    signal.addEventListener('abort', cancel, { once: true })
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  try {
    return await Promise.race([promise, limit])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

const release = stream => stream?.getTracks().forEach(track => {
  track.onended = null
  track.onmute = null
  track.stop()
})

const microphone = async session => {
  let stream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    })
  } catch (error) {
    if (['NotAllowedError', 'SecurityError'].includes(error.name)) {
      throw new Error('Allow microphone access for this site in your browser and device settings.')
    }
    if (error.name === 'NotFoundError') throw new Error('Connect a microphone and try again.')
    throw new Error('Could not open the microphone. Check whether another app is using it.')
  }
  // Permission prompts can outlive stop() and even a subsequent start().
  if (session.controller.signal.aborted) return release(stream)
  session.stream = stream
  const track = stream.getAudioTracks()[0]
  if (track?.readyState !== 'live') throw new Error('The microphone disconnected.')
  return track
}

const playClip = async (session, output, buffer, text) => {
  const { context } = session
  const { signal } = output.controller
  signal.throwIfAborted()
  const clip = buffer ? context.createBufferSource() : new window.SpeechSynthesisUtterance(text)
  const cancel = () => {
    if (buffer) clip.stop()
    else window.speechSynthesis.cancel()
  }
  output.cancel = cancel
  session.audible = true
  session.playedText = text
  output.onPlayback?.()
  output.onPlayback = null
  try {
    const done = new Promise((resolve, reject) => {
      if (buffer) {
        clip.buffer = buffer
        clip.connect(context.destination)
        clip.onended = resolve
        clip.start()
      } else {
        clip.onend = resolve
        clip.onerror = () => reject(new Error('Browser speech failed.'))
        window.speechSynthesis.speak(clip)
      }
    })
    const timeout = buffer ? buffer.duration * 1000 + 3000 : 5000 + text.length * 180
    await waitFor(done, signal, timeout, 'Speech playback timed out.')
  } catch (error) {
    if (!signal.aborted) cancel()
    throw error
  } finally {
    output.cancel = null
    if (buffer) {
      clip.onended = null
      clip.disconnect()
    } else {
      clip.onend = null
      clip.onerror = null
    }
    session.audible = false
    session.echoUntil = context.currentTime + ECHO_TAIL_MS / 1000
  }
}

const playSpeech = async (session, output, text) => {
  const { signal } = output.controller
  signal.throwIfAborted()
  const synthesis = new AbortController()
  const browserSpeech = window.speechSynthesis && window.SpeechSynthesisUtterance
  let cursor = 0
  try {
    const queue = createSpeechQueue({
      sources: [{ text }],
      synthesizeSpeech: api.synthesizeSpeech,
      signal: synthesis.signal,
    })
    while (cursor < text.length) {
      const page = await waitFor(queue.next(), signal, browserSpeech ? 4000 : 20000, 'Speech generation timed out.')
      if (!page) break
      const { blob, nextCursor } = page.result
      const decode = blob.arrayBuffer().then(bytes => session.context.decodeAudioData(bytes))
      const buffer = await waitFor(decode, signal, 5000, 'Could not decode speech.')
      await playClip(session, output, buffer, text.slice(cursor, nextCursor ?? text.length))
      cursor = nextCursor ?? text.length
    }
    return
  } catch (error) {
    if (signal.aborted || !browserSpeech) throw error
  } finally {
    synthesis.abort()
  }

  // Some browser voices stall on long strings. Resume at the first unplayed page.
  let rest = text.slice(cursor).trim()
  while (rest) {
    const space = rest.lastIndexOf(' ', 180)
    const end = rest.length <= 180 ? rest.length : space > 0 ? space : 180
    await playClip(session, output, null, rest.slice(0, end))
    rest = rest.slice(end).trimStart()
  }
}

const interrupt = session => {
  const output = session.output
  if (!output) return
  session.output = null
  output.controller.abort()
  output.cancel?.()
}

const createCapture = (session, { onStart, onText, onState, fail }) => {
  const rate = session.context.sampleRate
  const { signal } = session.controller
  const maxSamples = Math.min(rate * 120, 10 * 1024 * 1024)
  let frames = []
  let samples = 0
  let noise = 0.003
  let onset = 0
  let quiet = 0
  let voiced = 0
  let segments = []
  let finalizing = false
  let possibleEcho = ''

  const upload = async audio => {
    const request = new AbortController()
    try {
      const response = await waitFor(api.transcribeAudio(audio, { signal: request.signal }), signal, 125000, 'Transcription timed out.')
      return { text: response?.text?.trim() || '' }
    } catch (error) {
      return { error }
    } finally {
      request.abort()
    }
  }

  const flush = () => {
    segments.push(upload(wav(frames, samples, rate)))
    frames = []
    samples = 0
  }

  const finish = async () => {
    finalizing = true
    if (voiced >= 150) flush()
    frames = []
    samples = 0
    voiced = 0
    quiet = 0
    if (segments.length) onState('Transcribing…')
    const results = await Promise.all(segments)
    if (signal.aborted) return
    segments = []
    const error = results.find(result => result.error)?.error
    // Never submit a partial command when a segment failed.
    const text = error ? '' : results.map(result => result.text).filter(Boolean).join(' ')
    finalizing = false
    session.busy = false
    onText(isEcho(text, possibleEcho) ? '' : text)
    possibleEcho = ''
    if (signal.aborted) return
    if ([401, 403, 503].includes(error?.status)) return fail(error.message)
    if (!session.output) onState(error ? 'Could not transcribe. Listening…' : 'Listening…')
  }

  return ({ inputBuffer }) => {
    if (signal.aborted || finalizing) return
    const input = inputBuffer.getChannelData(0)
    const ms = input.length * 1000 / rate
    const rms = Math.sqrt(input.reduce((sum, value) => sum + value * value, 0) / input.length)
    const echo = session.audible || session.context.currentTime < session.echoUntil
    const threshold = Math.max(0.012, noise * 3)
    frames.push(Int16Array.from(input, value => Math.max(-1, Math.min(1, value)) * 32767))
    samples += input.length

    if (!session.busy) {
      while (samples - input.length >= rate * PRE_ROLL_MS / 1000) samples -= frames.shift().length
      if (!echo && rms < threshold) noise += (rms - noise) * 0.04
      // Require stronger, sustained speech over the speaker, but keep the mic live.
      const loud = rms >= (echo ? Math.max(0.035, threshold * 1.6) : threshold)
      onset = loud ? onset + ms : 0
      if (onset < (echo ? 160 : 80)) return
      session.busy = true
      possibleEcho = echo ? session.playedText : ''
      voiced = onset
      onset = 0
      interrupt(session)
      onStart()
      if (!signal.aborted) onState('Recording…')
      return
    }

    if (rms >= threshold * 0.7) {
      quiet = 0
      voiced += ms
    } else quiet += ms
    if (quiet >= SILENCE_MS) void finish()
    else if (samples >= maxSamples || (samples >= rate * 60 && quiet >= 250)) flush()
  }
}

export const createConversationAudio = ({ onStart, onText, onError, onState }) => {
  let active = null

  const stop = () => {
    const session = active
    if (!session) return
    active = null
    window.removeEventListener('pagehide', stop)
    release(session.stream)
    session.controller.abort()
    interrupt(session)
    if (session.processor) {
      session.processor.onaudioprocess = null
      session.processor.disconnect()
    }
    session.source?.disconnect()
    session.context.onstatechange = null
    void session.context.close().catch(() => {})
  }

  const start = async () => {
    stop()
    const AudioContext = window.AudioContext || window.webkitAudioContext
    if (!AudioContext) throw new Error('This browser does not support conversation audio.')

    const session = { context: new AudioContext(), controller: new AbortController(), echoUntil: 0 }
    active = session
    const { context, controller } = session
    const { signal } = controller
    const fail = message => {
      if (active !== session) return
      const pending = session.busy
      stop()
      if (pending) onText('')
      if (!active) onError(message)
    }

    try {
      window.addEventListener('pagehide', stop)
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        await waitFor(context.resume(), signal, 5000, 'Allow audio for this site and try again.')
        signal.throwIfAborted()
        session.ready = true
        session.playbackOnly = true
        onState('Playback only')
        return { playbackOnly: true }
      }
      // Both operations must begin in the toggle gesture, before the first await.
      const ready = Promise.all([
        microphone(session),
        context.resume(),
        api.getVoiceConfig({ signal }),
      ])
      onState('Requesting microphone access…')
      const [track, , config] = await waitFor(ready, signal, 30000, 'Audio startup timed out. Check microphone and sound permissions.')
      signal.throwIfAborted()
      if (!config?.speechAvailable) throw new Error('Transcription is unavailable. Check the Harness voice service.')
      if (track.readyState !== 'live' || track.muted) throw new Error('The microphone is disconnected or muted.')
      if (context.state !== 'running') throw new Error('Allow audio for this site and try again.')
      track.onended = () => fail('The microphone disconnected.')
      track.onmute = () => fail('The microphone was muted. Unmute it and try again.')
      context.onstatechange = () => {
        if (context.state !== 'running') fail('Conversation audio was interrupted.')
      }
      session.source = context.createMediaStreamSource(session.stream)
      // A silent output keeps processing active without monitoring the mic.
      session.processor = context.createScriptProcessor(1024, 1, 1)
      session.processor.onaudioprocess = createCapture(session, { onStart, onText, onState, fail })
      session.source.connect(session.processor)
      session.processor.connect(context.destination)
      session.ready = true
      onState('Listening…')
      return { playbackOnly: false }
    } catch (error) {
      if (active === session) stop()
      throw error
    }
  }

  const speak = async (text, onPlayback) => {
    const session = active
    if (!session?.ready || session.busy || session.output) return 'interrupted'
    if (!text?.trim()) return 'ended'
    const output = { controller: new AbortController(), onPlayback }
    session.output = output
    let failed = false
    try {
      onState('Speaking…')
      await playSpeech(session, output, text)
    } catch {
      failed = true
    }
    if (session.output !== output) return 'interrupted'
    session.output = null
    onState(session.playbackOnly ? 'Playback only' : 'Listening…')
    return failed ? 'failed' : 'ended'
  }

  return { start, speak, stop }
}
