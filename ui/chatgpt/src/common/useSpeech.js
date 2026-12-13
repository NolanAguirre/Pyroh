import { useEffect, useMemo, useRef } from 'react'
import { createSpeechSource, useAudioSpeech } from 'component-library'
import createChatApi from './chatApi.js'
import createSpeechBookmarks from './speechBookmarks.js'

const api = createChatApi()
const emptyMessages = []
const SAVE_INTERVAL = 750

export const messageSpeechId = (conversationId, messageId) => JSON.stringify(['chatgpt', conversationId, messageId])

const useSpeech = ({ conversationId, accountId, workspaceId, messages = emptyMessages, speechRef }) => {
  const scope = JSON.stringify([accountId ?? null, workspaceId ?? null, conversationId ?? null])
  const bookmarksRef = useRef(null)
  const runRef = useRef(null)
  if (!bookmarksRef.current) bookmarksRef.current = createSpeechBookmarks()
  const bookmarks = bookmarksRef.current
  const sources = useMemo(() => {
    const result = new Map()
    for (const message of messages) {
      if (message?.id === undefined || message?.id === null) continue
      const sourceId = messageSpeechId(conversationId, message.id)
      const text = typeof message.content === 'string' ? message.content : ''
      // Duplicate IDs cannot safely identify a canonical source.
      result.set(sourceId, result.has(sourceId) ? null : { sourceId, text })
    }
    return result
  }, [messages, conversationId])
  const speech = useAudioSpeech({ synthesizeSpeech: api.synthesizeSpeech, resetKey: scope })
  const saved = bookmarks.latest(scope, sources)
  const lastMessage = messages.at(-1)
  const lastSource = lastMessage ? sources.get(messageSpeechId(conversationId, lastMessage.id)) : null

  useEffect(() => {
    const run = runRef.current
    if (run?.scope === scope && sources.get(run.sourceId)?.text !== run.text) {
      run.invalid = true
      speech.stop()
      bookmarks.remove(scope, run.sourceId)
    }
    bookmarks.invalidate(scope, sources)
  }, [scope, sources, bookmarks])

  const readFrom = ({ sourceId, start, text } = {}) => {
    const canonical = sources.get(sourceId)
    if (!canonical || typeof text !== 'string' || canonical.text !== text || !text.trim()
      || !Number.isSafeInteger(start) || start < 0 || start >= text.length) return false
    const elements = [...(speechRef?.current?.querySelectorAll('[data-speech-source-id]') || [])]
      .filter(node => node.dataset.speechSourceId === sourceId)
    if (elements.length > 1) return false
    // Always map against the full canonical text. With no mounted DOM, the exact
    // message identity and text above are required before using an unmapped source.
    const source = createSpeechSource(elements[0], sourceId, canonical.text)
    speech.stop()
    const run = { scope, sourceId, text, start, invalid: false, timer: null, dirty: true }
    runRef.current = run

    const flush = () => {
      clearTimeout(run.timer)
      run.timer = null
      if (!run.invalid && run.dirty) {
        bookmarks.save({ scope: run.scope, sourceId: run.sourceId, text: run.text, start: run.start })
        run.dirty = false
      }
    }
    flush()
    return speech.toggle({ sources: [source] }, {
      startCursor: start,
      onProgress: position => {
        if (run.invalid || position.sourceId !== run.sourceId || position.text !== run.text
          || !Number.isSafeInteger(position.start) || position.start < 0 || position.start >= run.text.length
          || position.start === run.start) return
        run.start = position.start
        run.dirty = true
        if (run.timer === null) run.timer = setTimeout(flush, SAVE_INTERVAL)
      },
      onStop: () => {
        flush()
        if (runRef.current === run) runRef.current = null
      },
      onComplete: () => {
        run.invalid = true
        clearTimeout(run.timer)
        run.timer = null
        bookmarks.remove(run.scope, run.sourceId)
        if (runRef.current === run) runRef.current = null
      },
    })
  }

  const restart = () => {
    const current = runRef.current
    const source = current?.scope === scope && sources.get(current.sourceId)?.text === current.text
      ? current : bookmarks.latest(scope, sources) || lastSource
    if (source) return readFrom({ sourceId: source.sourceId, text: source.text, start: 0 })
    return false
  }

  const toggle = () => {
    if (speech.active) return speech.paused ? speech.resume() : speech.pause()
    const source = bookmarks.latest(scope, sources) || lastSource
    if (source) return readFrom({ sourceId: source.sourceId, text: source.text, start: source.start ?? 0 })
    return false
  }

  return { ...speech, toggle, restart, readFrom, canResume: Boolean(saved), disabled: !speech.active && !saved && !lastSource?.text.trim() }
}

export default useSpeech
