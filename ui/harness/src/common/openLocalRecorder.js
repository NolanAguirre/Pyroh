import { base } from './serviceRoutes'

const recorderPage = config => {
  const recorderUrl = new URL(`${base}/microphone.html`, window.location.href)
  if (config.localRecorder === true) {
    // Only the server can tell whether localhost on this device is Harness.
    recorderUrl.hostname = 'localhost'
  } else {
    recorderUrl.protocol = 'https:'
    recorderUrl.port = config.recorderPort || (window.location.port ? '6443' : '443')
  }
  recorderUrl.hash = window.location.origin
  return recorderUrl
}

// Check the actual HTTPS page before the click. Both window.open and the
// device audio picker need to run synchronously during the user's gesture.
export const recorderAvailable = config => {
  if (config.localRecorder === true) return true
  const url = recorderPage(config)
  return new Promise(resolve => {
    const frame = document.createElement('iframe')
    frame.hidden = true
    frame.referrerPolicy = 'no-referrer'
    frame.allow = "microphone 'none'"
    const finish = available => {
      clearTimeout(timeout)
      window.removeEventListener('message', receive)
      frame.remove()
      resolve(available)
    }
    const receive = event => {
      if (event.source !== frame.contentWindow || event.origin !== url.origin) return
      if (event.data?.type === 'mic-available') finish(true)
    }
    const timeout = setTimeout(() => finish(false), 4000)
    window.addEventListener('message', receive)
    frame.src = url.href
    document.body.append(frame)
  })
}

const openLocalRecorder = ({ config, onStart, onAudio, onError, onCancel }) => {
  const recorderUrl = recorderPage(config)
  const { origin } = recorderUrl
  const popup = window.open(recorderUrl.href, '_blank', 'popup,width=460,height=340')
  if (!popup) {
    onError('Allow pop-ups for this site and press Record again.')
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
        method: 'POST', headers: { 'X-Recorder-Request': 'start' }, signal: controller.signal, redirect: 'error',
      })
      if (!response.ok) throw new Error()
      const { ticket } = await response.json()
      if (!controller.signal.aborted) popup.postMessage({ type: 'mic-connect', ticket }, origin)
    } catch {
      if (!controller.signal.aborted) fail('Could not connect to the voice service. Try again.')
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
        timeout = setTimeout(() => fail('Microphone access timed out. Try again or choose a saved recording.'), 60000)
        break
      case 'mic-started':
        clearTimeout(timeout)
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
  let timeout = setTimeout(() => fail(`Could not reach the microphone at ${origin}. Check the connection and certificate trust.`), 15000)
  const watch = setInterval(() => {
    if (!popup.closed) return
    close()
    onCancel()
  }, 500)
  const stop = () => {
    popup.postMessage({ type: 'mic-stop' }, origin)
    timeout = setTimeout(() => fail('The recorder did not finish. Try again.'), 10000)
  }
  return { close, stop }
}

export default openLocalRecorder
