import { useCallback, useEffect, useRef, useState } from 'react'
import { createSpeechMusicSession, createSpeechQueue } from 'component-library'
import createSpeechHighlight from '../../../../../component-library/src/lib/speechHighlight'
import { apiFor } from '../../api'

const followPage = (audio, source, { segments, highlightExclusions }) => {
  if (!segments?.length || (!source.mappings?.length && !source.tables?.length)) return
  let sentence = null
  let word = null
  let frame = null
  const cancelFrame = () => {
    if (frame !== null) globalThis.cancelAnimationFrame?.(frame)
    frame = null
  }
  const stop = () => {
    cancelFrame()
    audio.onplaying = null
    audio.onpause = null
    audio.ontimeupdate = null
    highlight.stop()
  }
  // A refresh can replace the preview. Drop stale ranges without interrupting audio.
  const highlight = createSpeechHighlight({ onInvalid: stop })
  const update = () => {
    if (audio.paused) return
    const time = audio.currentTime
    const active = range => time >= range.startTime && time < range.endTime
    const nextSentence = segments.find(active) ?? null
    const nextWord = nextSentence?.words?.find(active) ?? null
    if (sentence === nextSentence && word === nextWord) return
    sentence = nextSentence
    word = nextWord
    highlight.update(source, sentence, word, highlightExclusions)
  }
  const tick = () => {
    frame = null
    if (audio.paused) return
    frame = globalThis.requestAnimationFrame?.(tick) ?? null
    update()
  }
  audio.onplaying = () => {
    if (frame === null) tick()
  }
  audio.onpause = cancelFrame
  audio.ontimeupdate = update
  return stop
}

export const createPlayback = (onChange, onWarning, audio = new Audio()) => {
  const controller = new AbortController()
  const warn = warning => {
    if (!controller.signal.aborted) onWarning(warning)
  }
  const musicSession = createSpeechMusicSession({ onWarning: warn })
  let acquisition = null
  const state = { paused: false, status: '', url: null, finish: null, resume: null, attempt: 0 }
  const waiting = new Set()
  const notify = () => onChange({ paused: state.paused, status: state.paused ? 'Paused' : state.status })
  const setStatus = status => {
    state.status = status
    notify()
  }
  const release = () => {
    state.attempt += 1
    state.resume = null
    audio.onended = null
    audio.onerror = null
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
    if (state.url) URL.revokeObjectURL(state.url)
    state.url = null
  }
  const wake = () => {
    waiting.forEach(resolve => resolve())
    waiting.clear()
  }
  const waitForResume = () => state.paused && !controller.signal.aborted
    ? new Promise(resolve => waiting.add(resolve))
    : Promise.resolve()
  const stop = () => {
    if (controller.signal.aborted) return
    controller.abort()
    musicSession.release()
    wake()
    if (state.finish) state.finish(false)
    else release()
  }
  const pause = () => {
    if (controller.signal.aborted) return
    state.paused = true
    state.attempt += 1
    audio.pause()
    notify()
  }
  const resume = () => {
    if (controller.signal.aborted) return
    state.paused = false
    notify()
    state.resume?.()
    wake()
  }
  const playPage = async ({ result, source }) => {
    await waitForResume()
    if (controller.signal.aborted) return false
    return new Promise((resolve, reject) => {
      const stopHighlight = followPage(audio, source, result)
      const finish = (completed, error) => {
        if (state.finish !== finish) return
        state.finish = null
        stopHighlight?.()
        release()
        if (error) reject(error)
        else resolve(completed)
      }
      state.finish = finish
      audio.onended = () => finish(true)
      audio.onerror = () => finish(false, new Error('Could not play the brief audio'))
      state.url = URL.createObjectURL(result.blob)
      audio.src = state.url
      state.resume = async () => {
        if (state.paused || controller.signal.aborted || state.finish !== finish) return
        if (audio.ended) {
          finish(true)
          return
        }
        state.attempt += 1
        const attempt = state.attempt
        const failed = error => {
          if (attempt === state.attempt && state.finish === finish && !state.paused && !controller.signal.aborted) finish(false, error)
        }
        try {
          if (!acquisition) {
            acquisition = Promise.resolve().then(() => {
              if (!controller.signal.aborted) return musicSession.acquire()
            }).catch(warn)
          }
          if (attempt !== state.attempt || state.finish !== finish || state.paused || controller.signal.aborted) return
          audio.play().catch(failed)
        } catch (error) {
          failed(error)
        }
      }
      setStatus('Reading the highlighted brief…')
      state.resume()
    })
  }
  const play = async (text, sourceId, source = { text }) => {
    const queue = createSpeechQueue({
      sources: [source], synthesizeSpeech: apiFor(sourceId).synthesizeSpeech, signal: controller.signal,
    })
    await waitForResume()
    if (controller.signal.aborted) return false
    while (!controller.signal.aborted) {
      await waitForResume()
      if (controller.signal.aborted) return false
      setStatus('Preparing speech…')
      const prepared = await queue.next()
      await waitForResume()
      if (controller.signal.aborted) return false
      if (!prepared) break
      if (!await playPage(prepared) || controller.signal.aborted) return false
    }
    return true
  }
  return { play, stop, pause, resume, waitForResume, setStatus, signal: controller.signal }
}

const useBriefingPlayback = ({ briefs, blockedIds, complete, isOpen, getSource }) => {
  const latest = useRef(null)
  latest.current = { briefs, blockedIds, complete, getSource }
  const current = useRef(null)
  const available = useRef(false)
  const pageHidden = useRef(false)
  const [state, setState] = useState({ activeId: null, paused: false, status: '' })
  const [error, setError] = useState('')

  const stop = useCallback(() => {
    const run = current.current
    current.current = null
    run?.playback.stop()
    setState({ activeId: null, paused: false, status: '' })
  }, [])

  useEffect(() => {
    available.current = isOpen
    if (!isOpen) stop()
    const hide = () => {
      pageHidden.current = true
      stop()
    }
    const show = () => {
      pageHidden.current = false
    }
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    return () => {
      available.current = false
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', show)
      const run = current.current
      current.current = null
      run?.playback.stop()
    }
  }, [isOpen, stop])

  useEffect(() => {
    const run = current.current
    if (run?.activeId && !run.saving && !briefs.some(brief => brief.id === run.activeId)) stop()
  }, [briefs, stop])

  const start = async () => {
    if (!available.current || pageHidden.current || current.current) return
    // Keep this snapshot fixed: new arrivals wait for the next explicit play.
    const ids = latest.current.briefs.filter(brief => !latest.current.blockedIds.has(brief.id)).map(brief => brief.id)
    const run = { activeId: null, saving: false, playback: null }
    run.playback = createPlayback(next => {
      if (current.current === run) setState({ activeId: run.activeId, ...next })
    }, warning => {
      if (current.current === run) setError(warning?.message || String(warning || 'Could not adjust music for speech'))
    })
    current.current = run
    setError('')
    try {
      for (const id of ids) {
        await run.playback.waitForResume()
        if (current.current !== run) return
        const brief = latest.current.briefs.find(item => item.id === id)
        if (!brief || latest.current.blockedIds.has(id)) continue
        const text = brief.brief || ''
        if (!text.trim()) throw new Error('This brief has no readable text')
        run.activeId = id
        const completed = await run.playback.play(text, id, latest.current.getSource(id, text))
        if (!completed || current.current !== run) return
        run.saving = true
        run.playback.setStatus('Saving listened progress…')
        const saved = await latest.current.complete(id)
        if (current.current !== run || !saved) return
        run.saving = false
        run.activeId = null
      }
    } catch (err) {
      if (current.current === run && !run.playback.signal.aborted) setError(err.message || 'Could not read the brief')
    } finally {
      run.playback.stop()
      if (current.current === run) {
        current.current = null
        setState({ activeId: null, paused: false, status: '' })
      }
    }
  }

  const stopFor = ids => {
    if (ids.includes(current.current?.activeId)) stop()
  }
  const pause = () => current.current?.playback.pause()
  const resume = () => current.current?.playback.resume()

  return { ...state, active: Boolean(state.activeId), error, start, stop, stopFor, pause, resume }
}

export default useBriefingPlayback
