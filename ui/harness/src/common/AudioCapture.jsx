import { useLayoutEffect, useRef } from 'react'
import { Button } from 'component-library'
import './audioCapture.css'

const AudioCapture = ({ cancel, live, record, choose, waiting, error, insecure }) => {
  const dialog = useRef(null)
  const device = useRef(null)
  const file = useRef(null)

  useLayoutEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => element.close()
  }, [])

  const select = event => {
    const audio = event.target.files?.[0]
    event.target.value = ''
    choose(audio)
  }

  const startLive = () => {
    cancel()
    live.toggle()
  }

  return (
    <dialog className="audio-capture" ref={dialog} aria-label="Speech-to-text options"
      onCancel={cancel} onKeyDown={event => event.stopPropagation()}>
      <div className="audio-capture__options column">
        <strong>Speech-to-text options</strong>
        {insecure && <span>Audio goes to {window.location.origin} over unencrypted HTTP.</span>}
        {waiting ? <span role="status">Start recording in the localhost window.</span> : (
          <>
            {live && (
              <Button type="button" onPointerDown={live.prepareMicrophone} onClick={startLive}>
                Record with microphone
              </Button>
            )}
            {record && (
              <Button type="button" variant={live ? 'secondary' : 'primary'} onClick={record}>
                Open local microphone in a separate window
              </Button>
            )}
            <input ref={device} hidden type="file" accept="audio/*" capture="user" onChange={select} />
            <Button type="button" variant="secondary" onClick={() => device.current.click()}>Use device recorder</Button>
            <input ref={file} hidden type="file" accept=".webm,.mp4,.m4a,.ogg,.oga,.wav,.mp3" onChange={select} />
            <Button type="button" variant="secondary" onClick={() => file.current.click()}>Choose a recording</Button>
            <span className="hint">WebM, MP4, M4A, Ogg, WAV or MP3 under 23 MB</span>
          </>
        )}
        {error && <span className="hint hint--error" role="alert">{error}</span>}
        <Button type="button" variant="ghost" onClick={cancel}>Cancel</Button>
      </div>
    </dialog>
  )
}

export default AudioCapture
