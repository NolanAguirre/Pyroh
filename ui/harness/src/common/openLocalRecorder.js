import { base } from './serviceRoutes'

const openLocalRecorder = ({ onStart, onAudio, onError, onCancel }) => {
  const recorderUrl = new URL(`${base}/microphone.html`, window.location.href)
  recorderUrl.hostname = 'localhost'
  recorderUrl.hash = window.location.origin
  const { origin } = recorderUrl
  const popup = window.open(recorderUrl.href, '_blank', 'popup,width=460,height=340')
  if (!popup) {
    onError('Allow pop-ups for this site or choose a recording.')
    return null
  }

  const controller = new AbortController()
  const close = () => {
    controller.abort()
    clearTimeout(timeout)
    clearInterval(watch)
    window.removeEventListener('message', receive)
    popup.close()
  }
  const fail = message => {
    close()
    onError(message)
  }
  const connect = async () => {
    try {
      const response = await fetch(`${base}/api/voice/recorder`, {
        method: 'POST', headers: { 'X-Recorder-Request': 'start' }, signal: controller.signal,
      })
      if (!response.ok) throw new Error()
      const { ticket } = await response.json()
      if (!controller.signal.aborted) popup.postMessage({ type: 'mic-connect', ticket }, origin)
    } catch {
      if (!controller.signal.aborted) fail('Could not connect to the local microphone. Try again.')
    }
  }
  const receive = event => {
    if (event.source !== popup || event.origin !== origin) return
    switch (event.data?.type) {
      case 'mic-ready':
        void connect()
        break
      case 'mic-connected':
        clearTimeout(timeout)
        break
      case 'mic-started':
        onStart()
        break
      case 'mic-audio':
        if (!(event.data.audio instanceof Blob)) return
        close()
        onAudio(event.data.audio, event.data.interrupted)
        break
      case 'mic-error':
        fail(event.data.message)
        break
    }
  }
  window.addEventListener('message', receive)
  let timeout = setTimeout(() => fail('Could not reach the local microphone. Try again or use a device recording.'), 8000)
  const watch = setInterval(() => {
    if (!popup.closed) return
    close()
    onCancel()
  }, 500)
  const stop = () => {
    popup.postMessage({ type: 'mic-stop' }, origin)
    timeout = setTimeout(() => fail('The local recorder did not finish. Try again.'), 10000)
  }
  return { close, stop }
}

export default openLocalRecorder
