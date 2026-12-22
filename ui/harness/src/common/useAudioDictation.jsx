import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Button, useAudioDictation as useLiveDictation } from 'component-library'
import openLocalRecorder, { recorderAvailable } from './openLocalRecorder'
import { base } from './serviceRoutes'

const idle = { recording: false, pending: false, recoverable: false, status: '', error: '', downloads: [] }

const http = typeof window !== 'undefined' && window.location.protocol === 'http:'
const loopback = http && /^(?:localhost|.+\.localhost|127(?:\.\d+){3}|\[::1\])$/.test(window.location.hostname)
const insecureHttp = http && !window.isSecureContext
const recorderConfig = (insecureHttp || loopback) && fetch(`${base}/api/voice/config`, {
  cache: 'no-store', signal: AbortSignal.timeout?.(5000),
}).then(async response => {
  if (!response.ok) return { available: false }
  const config = await response.json()
  return { ...config, available: !insecureHttp || await recorderAvailable(config) }
}).catch(() => ({ available: false }))

const usePopupDictation = ({ scopeKey, contextKey, enabled = true, transcribeAudio, rewriteTranscript, onFinal }) => {
  const [state, setState] = useState(idle)
  const [config, setConfig] = useState(null)
  const active = useRef(null)
  const callbacks = useRef(null)
  useLayoutEffect(() => { callbacks.current = { rewriteTranscript, onFinal } })
  useLayoutEffect(() => { recorderConfig.then(setConfig) }, [])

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

  const captureError = error => {
    discard()
    setState({ ...idle, error })
  }

  const record = () => {
    const operation = {}
    active.current = operation
    setState({ ...idle, pending: true, starting: true, status: 'Opening microphone…' })
    operation.recorder = openLocalRecorder({
      config,
      onStart: () => setState({ ...idle, recording: true, status: 'Recording… Stop to transcribe.' }),
      onAudio: (audio, interrupted) => {
        if (active.current !== operation || operation.audio) return
        const type = audio.type.split(';')[0]
        if (!['audio/webm', 'audio/mp4'].includes(type) || !audio.size || audio.size >= 23000000) {
          captureError('Could not use this recording. Try recording a shorter message.')
          return
        }
        operation.audio = audio.slice(0, audio.size, type)
        operation.filename = type === 'audio/mp4' ? 'recording.m4a' : 'recording.webm'
        operation.autoSubmit = !interrupted
        operation.interrupted = interrupted
        if (interrupted) operation.delivery = null
        void transcribe(operation)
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
    if (!enabled || !config?.available || stop()) return
    record()
  }

  return {
    ...state, supported: Boolean(config?.available), localRecorder: config?.localRecorder === true,
    unavailable: config?.available === false,
    requiresGesture: true, toggle, discard, interrupt: discard,
    finishForSubmit: stop,
    retry: () => { if (state.recoverable && active.current) void transcribe(active.current) },
  }
}

// File imports use the device's transcription and recovery state. The next
// microphone click still opens the configured recorder.
const withFileImport = (popup, device) => {
  if (device.pending || device.recoverable) return device
  if (device.status || device.error) {
    return {
      ...device,
      supported: popup.supported,
      requiresGesture: true,
      prepareMicrophone: undefined,
      toggle: () => {
        device.discard()
        popup.toggle()
      },
    }
  }
  return {
    ...popup,
    importFile: file => {
      if (popup.recording || popup.recoverable || (popup.pending && !popup.starting)) return
      popup.discard()
      device.importFile(file)
    },
  }
}

const NetworkMicrophoneHelp = () => {
  const path = window.location.pathname.startsWith('/chat/') ? '/chat/' : '/harness/'
  const url = `http://127.0.0.1:6060${path}`
  return (
    <details className="hint">
      <summary>Use your microphone over the local network</summary>
      <p>Use trusted HTTPS, or run this on the device with the microphone. Replace USER@HOST with your SSH login for the machine running Pyroh.</p>
      <code>ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:6060:127.0.0.1:6060 USER@HOST</code>
      <p>Keep the terminal open, open <a href={url} target="_blank" rel="noreferrer">{url}</a> and allow microphone access.</p>
    </details>
  )
}

const useHttpDictation = options => {
  const popup = usePopupDictation(options)
  const device = useLiveDictation(options)
  const [useDevice, setUseDevice] = useState(false)

  if (popup.unavailable || useDevice) {
    return {
      ...device,
      capture: device.supported ? device.capture : <NetworkMicrophoneHelp />,
      requiresGesture: true,
      status: device.status || (!device.error && device.fileCapture
        ? 'Live microphone unavailable. Record with your device or choose an audio file.'
        : ''),
    }
  }
  const recorder = withFileImport(popup, device)
  if (!popup.error || popup.recoverable) return recorder
  if (!device.supported) return { ...recorder, capture: <NetworkMicrophoneHelp /> }

  const chooseAudio = () => {
    popup.discard()
    setUseDevice(true)
    device.toggle()
  }
  return {
    ...recorder,
    capture: <Button type="button" variant="secondary" size="sm" onClick={chooseAudio}>
      Record or choose audio on this device
    </Button>,
  }
}

const useMicrophone = options => useLiveDictation({ ...options, allowFileCapture: false })

const useLiveWithRecorder = options => {
  const [separate, setSeparate] = useState(false)
  const [slowStart, setSlowStart] = useState(false)
  const live = useMicrophone(options)
  const popup = usePopupDictation(options)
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
    if (wasRecording.current || live.importing) return
    const timer = setTimeout(() => setSlowStart(true), 10000)
    return () => clearTimeout(timer)
  }, [live.pending, live.recording, live.importing])

  if (separate) return withFileImport(popup, live)
  const canSwitch = live.pending ? slowStart : live.error && !live.recording && !live.recoverable
  if (!popup.localRecorder || !canSwitch) return live

  const recordSeparately = () => {
    live.discard()
    setSeparate(true)
    popup.toggle()
  }
  return {
    ...live,
    capture: <Button type="button" variant="secondary" size="sm" onClick={recordSeparately}>
      Record in a separate window
    </Button>,
  }
}

const useAudioDictation = insecureHttp ? useHttpDictation : loopback ? useLiveWithRecorder : useMicrophone

export default useAudioDictation
