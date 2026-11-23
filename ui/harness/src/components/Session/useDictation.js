import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import api from '../../api'

const MAX_AUDIO_BYTES = 23 * 1000 * 1000
const MAX_DURATION_MS = 3 * 60 * 1000
const STOP_TIMEOUT_MS = 10000
const AUDIO_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
const IDLE = { recording: false, pending: false, status: '', error: '' }

const unavailableReason = () => {
  if (typeof window === 'undefined') return 'Audio dictation requires a browser.'
  if (!window.isSecureContext) return 'Microphone access requires HTTPS or localhost.'
  if (!window.navigator.mediaDevices?.getUserMedia || typeof window.MediaRecorder !== 'function') {
    return 'This browser does not support audio dictation. Try a browser with microphone recording support.'
  }
  return ''
}

const permissionError = (error) => {
  if (error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError') {
    return 'Microphone access was denied. Allow microphone access in your browser and try again.'
  }
  if (error?.name === 'SecurityError') return 'Microphone access is blocked by browser security settings.'
  if (error?.name === 'NotFoundError' || error?.name === 'DevicesNotFoundError') return 'No microphone was found. Connect a microphone and try again.'
  if (error?.name === 'NotReadableError' || error?.name === 'TrackStartError') return 'The microphone is unavailable or in use. Check your device and try again.'
  if (error?.name === 'OverconstrainedError') return 'The microphone cannot provide usable audio. Try another microphone.'
  if (error?.name === 'AbortError') return 'Microphone access was interrupted. Try again.'
  return 'Could not access the microphone. Check your browser permissions and device.'
}

const stopTracks = (operation) => {
  operation.stream?.getTracks().forEach((track) => {
    if (operation.trackEnded) track.removeEventListener('ended', operation.trackEnded)
    try {
      track.stop()
    } catch {
      // Continue releasing the remaining tracks if a device has already gone away.
    }
  })
  operation.stream = null
}

const release = (operation) => {
  if (!operation) return
  clearTimeout(operation.durationTimer)
  clearTimeout(operation.stopTimer)
  operation.controller?.abort()
  operation.chunks = []
  operation.bytes = 0
  const recorder = operation.recorder
  if (recorder) {
    recorder.ondataavailable = null
    recorder.onstop = null
    recorder.onerror = null
    try {
      if (recorder.state !== 'inactive') recorder.stop()
    } catch {
      // Tracks still need to be released when the recorder cannot stop normally.
    }
  }
  stopTracks(operation)
  operation.recorder = null
}

const useDictation = ({ sessionId, mode, onFinal }) => {
  const unsupported = unavailableReason()
  const supported = !unsupported
  const [state, setState] = useState(IDLE)
  const active = useRef(null)
  const scope = useRef(null)
  const callback = useRef(null)

  const cancel = useCallback(() => {
    const operation = active.current
    active.current = null
    release(operation)
  }, [])

  useLayoutEffect(() => {
    scope.current = { sessionId, mode }
    setState(IDLE)
    return () => {
      scope.current = null
      callback.current = null
      cancel()
    }
  }, [sessionId, mode, cancel])

  useLayoutEffect(() => {
    callback.current = onFinal
  }, [onFinal, sessionId, mode])

  const discard = useCallback(() => {
    cancel()
    if (scope.current) setState(IDLE)
  }, [cancel])

  const isCurrent = (operation) => scope.current === operation.scope && active.current === operation

  const finish = (operation, error = '', status = '') => {
    if (!isCurrent(operation)) return
    cancel()
    setState({ ...IDLE, status: error ? 'Dictation failed.' : status, error })
  }

  const tooLong = (operation) => (operation.stoppedAt || Date.now()) - operation.startedAt >= MAX_DURATION_MS
  const durationError = 'Recording reached the 3-minute limit and was discarded. Record a shorter message.'
  const sizeError = 'Recording reached the 23 MB limit and was discarded. Record a shorter message.'

  const transcribe = async (operation) => {
    if (!isCurrent(operation)) return
    clearTimeout(operation.stopTimer)
    clearTimeout(operation.durationTimer)
    stopTracks(operation)
    if (!operation.explicitStop || operation.phase !== 'stopping') {
      finish(operation, 'Recording stopped unexpectedly and was discarded. Check your microphone and try again.')
      return
    }
    if (tooLong(operation)) {
      finish(operation, durationError)
      return
    }
    operation.phase = 'transcribing'
    setState({ ...IDLE, pending: true, status: 'Transcribing audio…' })
    const result = { text: '' }
    try {
      // Use the actual output type, since a browser may choose different codecs.
      const mimeType = operation.chunks.find((chunk) => chunk.type)?.type || operation.recorder.mimeType
      if (!mimeType) {
        finish(operation, 'The browser did not identify the audio format. Try another browser.')
        return
      }
      const audio = new Blob(operation.chunks, { type: mimeType })
      operation.chunks = []
      if (!audio.size) {
        finish(operation, 'No audio was recorded. Check your microphone and try again.')
        return
      }
      if (audio.size >= MAX_AUDIO_BYTES) {
        finish(operation, sizeError)
        return
      }
      operation.controller = new AbortController()
      const response = await api.transcribeAudio(audio, { signal: operation.controller.signal })
      if (!isCurrent(operation)) return
      if (typeof response?.text !== 'string') {
        finish(operation, 'The transcription server returned an invalid response. Try again.')
        return
      }
      result.text = response.text.trim()
    } catch (error) {
      if (!isCurrent(operation)) return
      const message = error?.status === 413
        ? 'The transcription server rejected the audio size. Record a shorter message.'
        : error?.name === 'AbortError'
          ? 'Transcription was interrupted. Try recording again.'
          : typeof error?.body?.error === 'string' && error.body.error.trim()
            ? error.body.error
            : 'Could not transcribe the audio. Check your connection and try again.'
      finish(operation, message)
      return
    }
    if (!result.text) {
      finish(operation, 'No speech was detected. Try recording again.')
      return
    }
    try {
      callback.current?.(result.text, operation.delivery)
    } catch {
      finish(operation, 'Audio was transcribed, but the text could not be added to the composer.')
      return
    }
    finish(operation, '', 'Transcription complete.')
  }

  const start = async (operation) => {
    try {
      const stream = await window.navigator.mediaDevices.getUserMedia({ audio: true })
      operation.stream = stream
      if (!isCurrent(operation)) {
        stopTracks(operation)
        return
      }
      operation.phase = 'starting'
      const tracks = stream.getAudioTracks()
      if (!tracks.length || tracks.some((track) => track.readyState !== 'live')) {
        finish(operation, 'The microphone disconnected before recording started. Reconnect it and try again.')
        return
      }
      const Recorder = window.MediaRecorder
      const mimeType = typeof Recorder.isTypeSupported === 'function'
        ? AUDIO_TYPES.find((type) => Recorder.isTypeSupported(type))
        : ''
      const recorder = mimeType ? new Recorder(stream, { mimeType }) : new Recorder(stream)
      operation.recorder = recorder
      operation.trackEnded = () => {
        finish(operation, 'The microphone disconnected or access was revoked. The recording was discarded.')
      }
      tracks.forEach((track) => track.addEventListener('ended', operation.trackEnded))
      recorder.onerror = () => {
        finish(operation, 'Audio recording failed and was discarded. Check your microphone and try again.')
      }
      recorder.ondataavailable = ({ data }) => {
        if (!isCurrent(operation)) return
        if (tooLong(operation)) {
          finish(operation, durationError)
          return
        }
        if (!data?.size) return
        if (operation.bytes + data.size >= MAX_AUDIO_BYTES) {
          finish(operation, sizeError)
          return
        }
        operation.bytes += data.size
        operation.chunks.push(data)
      }
      recorder.onstop = () => { void transcribe(operation) }
      operation.startedAt = Date.now()
      recorder.start(250)
      if (!isCurrent(operation)) return
      operation.phase = 'recording'
      operation.durationTimer = setTimeout(() => finish(operation, durationError), MAX_DURATION_MS)
      setState({ ...IDLE, recording: true, status: 'Recording… Stop to transcribe.' })
    } catch (error) {
      finish(operation, operation.phase === 'permission'
        ? permissionError(error)
        : 'Could not start audio recording. Check your microphone or try another browser.')
    }
  }

  const stop = (operation) => {
      if (operation.phase !== 'recording') return
      if (tooLong(operation)) {
        finish(operation, durationError)
        return
      }
      if (operation.recorder.state !== 'recording') {
        finish(operation, 'Recording stopped unexpectedly and was discarded. Try recording again.')
        return
      }
      if (operation.stream.getAudioTracks().some((track) => track.readyState !== 'live')) {
        finish(operation, 'The microphone disconnected or access was revoked. The recording was discarded.')
        return
      }
      operation.phase = 'stopping'
      operation.explicitStop = true
      operation.stoppedAt = Date.now()
      clearTimeout(operation.durationTimer)
      setState({ ...IDLE, pending: true, status: 'Finishing recording…' })
      operation.stopTimer = setTimeout(() => {
        finish(operation, 'The browser could not finish recording. The audio was discarded. Try again.')
      }, STOP_TIMEOUT_MS)
      try {
        operation.recorder.stop()
        stopTracks(operation)
      } catch {
        finish(operation, 'Could not finish recording. The audio was discarded. Try again.')
      }
  }

  const finishForSubmit = (delivery) => {
    const operation = active.current
    if (!operation) return false
    if (['recording', 'stopping', 'transcribing'].includes(operation.phase)) {
      if (!operation.delivery) operation.delivery = delivery
      if (operation.phase === 'recording') stop(operation)
    }
    return true
  }

  const toggle = () => {
    if (!scope.current || scope.current.sessionId !== sessionId || scope.current.mode !== mode) return
    const operation = active.current
    if (operation) {
      stop(operation)
      return
    }
    const reason = unavailableReason()
    if (reason) {
      setState({ ...IDLE, status: 'Dictation unavailable.', error: reason })
      return
    }
    const next = {
      scope: scope.current,
      phase: 'permission',
      stream: null,
      recorder: null,
      chunks: [],
      bytes: 0,
      startedAt: 0,
      stoppedAt: 0,
      explicitStop: false,
      controller: null,
      durationTimer: null,
      stopTimer: null,
      trackEnded: null,
    }
    active.current = next
    setState({ ...IDLE, pending: true, status: 'Waiting for microphone permission…' })
    void start(next)
  }

  return {
    supported,
    ...state,
    status: unsupported ? 'Dictation unavailable.' : state.status,
    error: unsupported || state.error,
    toggle,
    finishForSubmit,
    discard,
  }
}

export default useDictation
