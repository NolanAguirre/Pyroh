import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Button, useAudioDictation as useLiveDictation } from 'component-library'
import openLocalRecorder from './openLocalRecorder'
import './audioCapture.css'

const idle = { recording: false, pending: false, recoverable: false, status: '', error: '', downloads: [] }
const formats = {
  webm: 'audio/webm', mp4: 'audio/mp4', m4a: 'audio/mp4',
  ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', mp3: 'audio/mpeg',
}

const AudioCapture = ({ cancel, record, choose, error, waiting }) => {
  const dialog = useRef(null)
  const input = useRef(null)
  useLayoutEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => element.close()
  }, [])

  return (
    <dialog className="audio-capture" ref={dialog} aria-label="Record or choose audio"
      onCancel={cancel} onKeyDown={event => event.stopPropagation()}>
      <strong>Record or choose audio</strong>
      <p>Audio goes to {window.location.origin} over unencrypted HTTP.</p>
      {waiting ? <p role="status">Start recording in the localhost window.</p> : <>
        <Button type="button" onClick={record}>Open local microphone</Button>
        <p>Requires Harness on this device at localhost:6060.</p>
        <input ref={input} hidden type="file" accept="audio/*" capture="user"
          onChange={event => choose(event.target.files?.[0])} />
        <Button type="button" variant="secondary" onClick={() => input.current.click()}>Use device recorder</Button>
        <label>Or choose a recording (under 23 MB)
          <input type="file" accept=".webm,.mp4,.m4a,.ogg,.oga,.wav,.mp3"
            onChange={event => choose(event.target.files?.[0])} />
        </label>
      </>}
      {error && <p role="alert">{error}</p>}
      <Button type="button" variant="ghost" onClick={cancel}>Cancel</Button>
    </dialog>
  )
}

const useHttpDictation = ({ scopeKey, contextKey, enabled = true, transcribeAudio, rewriteTranscript, onFinal }) => {
  const [state, setState] = useState(idle)
  const active = useRef(null)
  const callbacks = useRef(null)
  useLayoutEffect(() => { callbacks.current = { rewriteTranscript, onFinal } })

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
      setState({ ...idle, choosing: true, error: 'Choose a nonempty WebM, MP4, M4A, Ogg, WAV or MP3 recording under 23 MB.' })
      return
    }
    operation.audio = audio.slice(0, audio.size, format)
    operation.filename = audio.name || (format === 'audio/mp4' ? 'recording.m4a' : 'recording.webm')
    operation.autoSubmit = recorded
    void transcribe(operation)
  }

  const record = () => {
    const operation = active.current
    setState({ ...idle, choosing: true, waiting: true })
    operation.recorder = openLocalRecorder({
      onStart: () => setState({ ...idle, recording: true, status: 'Recording on localhost… Stop to transcribe.' }),
      onAudio: (audio, interrupted) => {
        operation.interrupted = interrupted
        if (interrupted) operation.delivery = null
        choose(audio, !interrupted)
      },
      onError: error => setState({ ...idle, choosing: true, error }),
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
    if (!enabled || stop()) return
    active.current = {}
    setState({ ...idle, choosing: true })
  }

  return {
    ...state, supported: true, requiresGesture: true, toggle, discard, interrupt: discard,
    finishForSubmit: stop,
    retry: () => { if (state.recoverable && active.current) void transcribe(active.current) },
    capture: state.choosing && <AudioCapture cancel={discard} record={record} choose={choose}
      error={state.error} waiting={state.waiting} />,
  }
}

const useAudioDictation = typeof window !== 'undefined' && !window.isSecureContext && window.location.protocol === 'http:'
  ? useHttpDictation : useLiveDictation

export default useAudioDictation
