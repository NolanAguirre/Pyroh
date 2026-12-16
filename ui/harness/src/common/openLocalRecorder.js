const origin = 'http://localhost:6060'

const openLocalRecorder = ({ onStart, onAudio, onError, onCancel }) => {
  const popup = window.open(`${origin}/harness/microphone.html#${window.location.origin}`, '_blank', 'popup,width=460,height=340')
  if (!popup) {
    onError('Allow pop-ups for this site or choose a recording.')
    return null
  }

  const close = () => {
    clearTimeout(timeout)
    clearInterval(watch)
    window.removeEventListener('message', receive)
    popup.close()
  }
  const fail = message => {
    close()
    onError(message)
  }
  const receive = event => {
    if (event.source !== popup || event.origin !== origin) return
    switch (event.data?.type) {
      case 'mic-ready':
        clearTimeout(timeout)
        popup.postMessage({ type: 'mic-connect' }, origin)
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
  let timeout = setTimeout(() => fail('Could not reach the Harness recorder on localhost:6060. Use a device recording instead.'), 8000)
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
