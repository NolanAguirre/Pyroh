import { useEffect, useMemo, useRef, useState } from 'react'
import api from '../../api'
import { hideRecordedPlanText, questionEvents, transcriptItems, userEvents, withProviderPrompts } from '../Transcript/items'

const speechChunks = (text) => {
  const chunks = []
  let remaining = text.trim()
  while (remaining) {
    let end = Math.min(remaining.length, 4000)
    if (end < remaining.length) {
      const boundary = remaining.slice(0, end).search(/\s+\S*$/)
      if (boundary > end / 2) end = boundary
      const last = remaining.charCodeAt(end - 1)
      if (last >= 0xD800 && last <= 0xDBFF) end -= 1
    }
    chunks.push(remaining.slice(0, end))
    remaining = remaining.slice(end).trimStart()
  }
  return chunks
}

const createPlayback = () => {
  const controller = new AbortController()
  const audio = new Audio()
  let url = null
  let cancelPlayback = null

  const release = () => {
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
    if (url) URL.revokeObjectURL(url)
    url = null
  }

  const stop = () => {
    controller.abort()
    cancelPlayback?.()
    release()
  }

  const play = (blob) => new Promise((resolve, reject) => {
    if (controller.signal.aborted) {
      resolve()
      return
    }
    const finish = (error) => {
      audio.onended = null
      audio.onerror = null
      cancelPlayback = null
      release()
      if (error) reject(error)
      else resolve()
    }
    cancelPlayback = () => finish()
    audio.onended = () => finish()
    audio.onerror = () => finish(new Error('Could not play the speech audio'))
    url = URL.createObjectURL(blob)
    audio.src = url
    audio.play().catch(finish)
  })

  return { signal: controller.signal, play, stop }
}

const useReadAloud = ({ sessionId, events, runs, questions }) => {
  const playbackRef = useRef(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const text = useMemo(() => {
    const items = hideRecordedPlanText(withProviderPrompts(transcriptItems([
      ...events,
      ...userEvents(runs),
      ...questionEvents(questions),
    ].sort((a, b) => (a.ts || 0) - (b.ts || 0)))))
    const messages = items.filter((item) => ['text', 'user', 'question_message'].includes(item.type)
      && (!item.recipient || ['all', 'user'].includes(item.recipient))
      && item.channel !== 'analysis')
    return messages[messages.length - 1]?.text?.trim() || ''
  }, [events, runs, questions])

  useEffect(() => {
    setStatus('')
    setError('')
    return () => {
      const playback = playbackRef.current
      playbackRef.current = null
      playback?.stop()
    }
  }, [sessionId])

  const toggle = async () => {
    if (playbackRef.current) {
      const playback = playbackRef.current
      playbackRef.current = null
      playback.stop()
      setStatus('')
      return
    }
    if (!text) return
    const playback = createPlayback()
    playbackRef.current = playback
    setError('')
    try {
      for (const chunk of speechChunks(text)) {
        setStatus('Preparing speech…')
        const blob = await api.synthesizeSpeech(chunk, { signal: playback.signal })
        if (playback.signal.aborted) return
        setStatus('Reading the latest message…')
        await playback.play(blob)
        if (playback.signal.aborted) return
      }
    } catch (err) {
      if (!playback.signal.aborted) setError(err.message || 'Could not read the message')
    } finally {
      playback.stop()
      if (playbackRef.current === playback) {
        playbackRef.current = null
        setStatus('')
      }
    }
  }

  return { toggle, active: Boolean(status), status, error, hasText: Boolean(text) }
}

export default useReadAloud
