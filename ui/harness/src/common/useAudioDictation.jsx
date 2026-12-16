import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Button, useAudioDictation as useLiveDictation } from 'component-library'
import openLocalRecorder from './openLocalRecorder'
import { base } from './serviceRoutes'
import AudioCapture from './AudioCapture'

const idle = { recording: false, pending: false, recoverable: false, status: '', error: '', downloads: [] }
const formats = {
  webm: 'audio/webm', mp4: 'audio/mp4', m4a: 'audio/mp4',
  ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', mp3: 'audio/mpeg',
}

const http = typeof window !== 'undefined' && window.location.protocol === 'http:'
const loopback = http && /^(?:localhost|.+\.localhost|127(?:\.\d+){3}|\[::1\])$/.test(window.location.hostname)
const insecureHttp = http && !window.isSecureContext
const recorderConfig = (insecureHttp || loopback) && fetch(`${base}/api/voice/config`, {
  cache: 'no-store', signal: AbortSignal.timeout?.(5000),
}).then(response => response.json()).then(config => config.localRecorder === true).catch(() => false)

const useHttpDictation = ({ scopeKey, contextKey, enabled = true, transcribeAudio, rewriteTranscript, onFinal, captureOptions }, live) => {
  const [state, setState] = useState(idle)
  const [local, setLocal] = useState(recorderConfig ? null : false)
  const input = useRef(null)
  const active = useRef(null)
  const callbacks = useRef(null)
  useLayoutEffect(() => { callbacks.current = { rewriteTranscript, onFinal } })
  useLayoutEffect(() => { if (recorderConfig) recorderConfig.then(setLocal) }, [])

  const discard = useCallback(() => {
    const operation = active.current
    active.current = null
    operation?.recorder?.close()
    operation?.controller?.abort()
    if (operation?.url) URL.revokeObjectURL(operation.url)
    setState(idle)
  }, [])

  useLayoutEffect(() => {
    window.addEventListener('pagehide', discard)
    return () => {
      window.removeEventListener('pagehide', discard)
      discard()
    }
  }, [scopeKey, contextKey, enabled, transcribeAudio, discard])

  const transcribe = async operation => {
    const controller = new AbortController()
    operation.controller = controller
    const timeout = setTimeout(() => controller.abort(), 180000)
    setState({ ...idle, pending: true, status: 'Transcribing recording…' })
    try {
      if (!operation.text) {
        const response = await transcribeAudio(operation.audio, { signal: controller.signal })
        if (active.current !== operation) return
        const original = response?.text?.trim()
        if (!original) throw new Error('No speech was detected. Try another recording.')
        operation.original = original
        operation.text = original
        if (callbacks.current.rewriteTranscript) {
          setState({ ...idle, pending: true, status: 'Simplifying transcript…' })
          const result = await callbacks.current.rewriteTranscript(original, { signal: controller.signal }).catch(() => null)
          if (active.current !== operation) return
          if (result?.text?.trim()) operation.text = result.text
        }
      }
      callbacks.current.onFinal(operation.text, operation.delivery, {
        autoSubmit: operation.autoSubmit, originalText: operation.original,
      })
      if (active.current === operation) {
        discard()
        if (operation.interrupted) setState({ ...idle, status: 'Recording stopped early. Review the transcript before sending.' })
      }
    } catch (error) {
      if (active.current !== operation) return
      operation.autoSubmit = false
      operation.delivery = null
      operation.url ||= URL.createObjectURL(operation.audio)
      setState({ ...idle, recoverable: true, retryable: true,
        downloads: [{ url: operation.url, name: operation.filename, part: 1 }],
        error: controller.signal.aborted ? 'Transcription timed out.' : error.message || 'Could not transcribe the recording.',
      })
    } finally {
      clearTimeout(timeout)
    }
  }

  const openOptions = () => {
    if (!enabled || active.current) return
    if (live?.error) live.discard()
    setState({ ...idle, choosing: true })
  }

  const captureError = error => {
    discard()
    setState({ ...idle, choosing: captureOptions, error })
  }

  const choose = (audio, recorded = false) => {
    const operation = active.current
    if (!audio || !operation || operation.audio) return
    const extension = audio.name?.split('.').pop().toLowerCase()
    const type = audio.type.split(';')[0]
    const format = Object.values(formats).includes(type) ? type : Object.hasOwn(formats, extension) && formats[extension]
    if (!format || !audio.size || audio.size >= 23000000) {
      captureError('Use a nonempty WebM, MP4, M4A, Ogg, WAV or MP3 recording under 23 MB.')
      return
    }
    operation.audio = audio.slice(0, audio.size, format)
    operation.filename = audio.name || (format === 'audio/mp4' ? 'recording.m4a' : 'recording.webm')
    operation.autoSubmit = recorded
    void transcribe(operation)
  }

  const selectRecording = audio => {
    if (!audio || !enabled || active.current) return
    active.current = {}
    choose(audio)
  }

  const record = () => {
    if (!enabled || !local || active.current) return
    const operation = {}
    active.current = operation
    setState({ ...idle, choosing: state.choosing, pending: true, status: 'Opening microphone…' })
    operation.recorder = openLocalRecorder({
      onStart: () => setState({ ...idle, recording: true, status: 'Recording… Stop to transcribe.' }),
      onAudio: (audio, interrupted) => {
        operation.interrupted = interrupted
        if (interrupted) operation.delivery = null
        choose(audio, !interrupted)
      },
      onError: captureError,
      onCancel: discard,
    })
  }

  const stop = delivery => {
    const operation = active.current
    if (!operation) return false
    if (state.recording || state.pending) operation.delivery ||= delivery
    if (state.recording) {
      setState({ ...idle, pending: true, status: 'Finishing recording…' })
      operation.recorder.stop()
    }
    return true
  }

  const toggle = () => {
    if (!enabled || local === null || stop()) return
    if (!local) {
      if (captureOptions) return openOptions()
      setState({ ...idle, status: 'Live dictation on another device requires HTTPS. Use a device recording over HTTP.' })
      input.current.click()
      return
    }
    record()
  }

  return {
    ...state, supported: local !== null, localRecorder: local, requiresGesture: true, toggle, discard, interrupt: discard,
    openOptions,
    fileCapture: captureOptions && !local && !live,
    finishForSubmit: stop,
    retry: () => { if (state.recoverable && active.current) void transcribe(active.current) },
    capture: captureOptions ? state.choosing && (
      <AudioCapture cancel={discard} record={local ? record : null} choose={selectRecording}
        live={live} waiting={state.pending} error={state.error} insecure={insecureHttp} />
    ) : <input key={`${scopeKey}:${contextKey}`} ref={input} type="file" accept="audio/*" capture="user"
      hidden={!local || !state.error || state.recoverable} aria-label="Use a device recording"
      onChange={event => {
        const audio = event.target.files?.[0]
        event.target.value = ''
        selectRecording(audio)
      }} />,
  }
}

const useLiveWithRecorder = options => {
  const [separate, setSeparate] = useState(false)
  const [slowStart, setSlowStart] = useState(false)
  const live = useLiveDictation({ ...options, enabled: !separate && options.enabled !== false })
  const popup = useHttpDictation(options, !separate && !live.fileCapture ? live : null)
  const wasRecording = useRef(false)

  useLayoutEffect(() => {
    setSeparate(false)
  }, [options.scopeKey, options.contextKey, options.enabled, options.transcribeAudio])

  useLayoutEffect(() => {
    setSlowStart(false)
    if (!live.pending) {
      wasRecording.current = live.recording
      return
    }
    // Only offer to cancel a pending microphone request, never an upload.
    if (wasRecording.current || live.fileCapture) return
    const timer = setTimeout(() => setSlowStart(true), 10000)
    return () => clearTimeout(timer)
  }, [live.pending, live.recording, live.fileCapture])

  if (separate || live.fileCapture || popup.choosing || popup.pending || popup.recording || popup.recoverable) return popup
  const canSwitch = live.pending ? slowStart : live.error && !live.recording && !live.recoverable
  const dictation = options.captureOptions ? { ...live, openOptions: popup.openOptions } : live
  if (!popup.localRecorder || !canSwitch) return dictation

  const recordSeparately = () => {
    live.discard()
    setSeparate(true)
    popup.toggle()
  }
  return {
    ...dictation,
    capture: <Button type="button" variant="secondary" size="sm" onClick={recordSeparately}>
      Record in a separate window
    </Button>,
  }
}

export const useComposerDictation = insecureHttp ? useHttpDictation : useLiveWithRecorder
const useAudioDictation = insecureHttp ? useHttpDictation : loopback ? useLiveWithRecorder : useLiveDictation

export default useAudioDictation
