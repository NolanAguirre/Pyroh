import { useEffect, useRef, useState } from 'react'
import { Button } from 'component-library'
import api from '../api'
import { completionSpeechClient, disableCompletionSpeech } from '../common/completionSpeech'
import { createPlayback } from './Briefing/useBriefingPlayback'
import { urlWithSelection } from '../appUrl'
import './Session/CompletionNotification.css'

const CompletionDelivery = ({ conversation }) => {
  const [notice, setNotice] = useState(null)
  const playback = useRef(null)
  const conversationActive = useRef(conversation)
  conversationActive.current = conversation

  useEffect(() => {
    let stopped = false
    let running = false
    let timer
    const poll = async () => {
      clearTimeout(timer)
      const client = completionSpeechClient()
      if (stopped || running || !client.enabled) return
      running = true
      try {
        // Conversation announces new completions itself. Finish any already claimed.
        if (conversationActive.current) return
        const events = await api.claimCompletionSpeech(client.clientId)
        for (const event of events) {
          if (stopped) break
          const url = urlWithSelection(new URL(window.location.href), event.workspaceId, event.sessionId, null, null, null)
          setNotice({ text: `${event.name}: ${event.text}`, url: url.href, status: 'Preparing spoken update…' })
          const player = createPlayback(next => {
            if (!stopped) setNotice(current => current ? { ...current, status: next.status } : current)
          }, client.audio)
          playback.current = player
          let status = 'failed'
          try {
            if (await player.play(`${event.name}. ${event.text}`, event.sessionId || event.workspaceId)) status = 'spoken'
            if (!stopped) setNotice(current => current ? { ...current, status: status === 'spoken' ? 'Spoken update complete. Also saved in Brief.' : 'Playback stopped. Update saved in Brief.' } : current)
          } catch {
            disableCompletionSpeech()
            if (!stopped) setNotice(current => ({ ...current, status: '', error: 'Audio could not play. Allow site audio and read this update in Brief.' }))
          } finally {
            player.stop()
            playback.current = null
            await api.finishCompletionSpeech(event, client.clientId, status)
            window.dispatchEvent(new Event('harness:completion-delivered'))
          }
        }
      } catch (err) {
        if (!stopped) setNotice(current => ({ ...current, error: err.message || 'Could not receive completion updates. Updates remain in Brief.' }))
      } finally {
        running = false
        if (!stopped) timer = setTimeout(poll, 5000)
      }
    }
    const hide = () => {
      stopped = true
      clearTimeout(timer)
      playback.current?.stop()
    }
    const show = () => {
      stopped = false
      poll()
    }
    window.addEventListener('harness:completion-speech-enabled', poll)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    poll()
    return () => {
      hide()
      window.removeEventListener('harness:completion-speech-enabled', poll)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', show)
    }
  }, [])

  if (!notice) return null
  return (
    <div className="completion-delivery row card-section" role="status">
      <div className="column">
        {notice.url && <a href={notice.url}>{notice.text}</a>}
        {notice.status && <span className="hint">{notice.status}</span>}
        {notice.error && <span className="hint hint--error" role="alert">{notice.error}</span>}
      </div>
      <Button size="sm" variant="secondary" onClick={() => {
        playback.current?.stop()
        setNotice(null)
      }}>{playback.current ? 'Stop speech' : 'Dismiss'}</Button>
    </div>
  )
}

export default CompletionDelivery
