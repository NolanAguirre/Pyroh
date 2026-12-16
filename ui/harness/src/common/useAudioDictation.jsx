import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useAudioDictation as useLiveDictation } from 'component-library'
import openLocalRecorder from './openLocalRecorder'
import { base } from './serviceRoutes'

const idle = { recording: false, pending: false, recoverable: false, status: '', error: '', downloads: [] }
const formats = {
  webm: 'audio/webm', mp4: 'audio/mp4', m4a: 'audio/mp4',
  ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', mp3: 'audio/mpeg',
}

const insecureHttp = typeof window !== 'undefined' && !window.isSecureContext && window.location.protocol === 'http:'
const recorderConfig = insecureHttp && fetch(`${base}/api/voice/config`, {
  cache: 'no-store', signal: AbortSignal.timeout(5000),
}).then(response => response.json()).then(config => config.localRecorder === true).catch(() => false)

const useHttpDictation = ({ scopeKey, contextKey, enabled = true, transcribeAudio, rewriteTranscript, onFinal }) => {
  const [state, setState] = useState(idle)
  const [local, setLocal] = useState(null)
  const input = useRef(null)
  const active = useRef(null)
  const callbacks = useRef(null)
  useLayoutEffect(() => { callbacks.current = { rewriteTranscript, onFinal } })
  useLayoutEffect(() => { recorderConfig.then(setLocal) }, [])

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

  const choose = (audio, recorded = false) => {
    const operation = active.current
    if (!audio || !operation || operation.audio) return
    const extension = audio.name?.split('.').pop().toLowerCase()
    const type = audio.type.split(';')[0]
    const format = Object.values(formats).includes(type) ? type : Object.hasOwn(formats, extension) && formats[extension]
    if (!format || !audio.size || audio.size >= 23000000) {
      discard()
      setState({ ...idle, error: 'Use a nonempty WebM, MP4, M4A, Ogg, WAV or MP3 recording under 23 MB.' })
      return
    }
    operation.audio = audio.slice(0, audio.size, format)
    operation.filename = audio.name || (format === 'audio/mp4' ? 'recording.m4a' : 'recording.webm')
    operation.autoSubmit = recorded
    void transcribe(operation)
  }

  const record = () => {
    const operation = active.current
    setState({ ...idle, pending: true, status: 'Opening microphone…' })
    operation.recorder = openLocalRecorder({
      onStart: () => setState({ ...idle, recording: true, status: 'Recording… Stop to transcribe.' }),
      onAudio: (audio, interrupted) => {
        operation.interrupted = interrupted
        if (interrupted) operation.delivery = null
        choose(audio, !interrupted)
      },
      onError: error => {
        discard()
        setState({ ...idle, error })
      },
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
      setState({ ...idle, status: 'Live dictation on another device requires HTTPS. Use a device recording over HTTP.' })
      input.current.click()
      return
    }
    active.current = {}
    record()
  }

  return {
    ...state, supported: local !== null, requiresGesture: true, toggle, discard, interrupt: discard,
    finishForSubmit: stop,
    retry: () => { if (state.recoverable && active.current) void transcribe(active.current) },
    capture: <input key={`${scopeKey}:${contextKey}`} ref={input} type="file" accept="audio/*" capture="user"
      hidden={!local || !state.error || state.recoverable} aria-label="Use a device recording"
      onChange={event => {
        const audio = event.target.files?.[0]
        event.target.value = ''
        if (!audio || !enabled || active.current) return
        active.current = {}
        choose(audio)
      }} />,
  }
}

const useAudioDictation = insecureHttp ? useHttpDictation : useLiveDictation

export default useAudioDictation
