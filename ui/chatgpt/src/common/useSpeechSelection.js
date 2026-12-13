import { useEffect, useRef, useState } from 'react'
import { createSpeechSource } from 'component-library'
import { messageSpeechId } from './useSpeech.js'

const controlSelector = 'button, input, textarea, select, option, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="textbox"], [role="combobox"], [data-speech-ignore]'
const editorSelector = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"]'
const elementFor = node => node?.nodeType === 1 ? node : node?.parentElement

const useSpeechSelection = ({ speechRef, messages, conversationId, accountId, workspaceId }) => {
  const [target, setTarget] = useState(null)
  const toolbarRef = useRef(null)
  const latest = useRef(messages)
  latest.current = messages
  const scope = JSON.stringify([conversationId, accountId, workspaceId])

  useEffect(() => {
    setTarget(null)
    const root = speechRef.current
    const document = root?.ownerDocument
    if (!document) return undefined

    const select = () => {
      if (elementFor(document.activeElement)?.closest(editorSelector)) {
        setTarget(null)
        return
      }
      const selection = document.getSelection()
      // Keyboard focus can collapse a range. Keep the captured offset until the
      // user selects elsewhere, clicks away, enters an editor, or dismisses it.
      if (!selection || selection.isCollapsed || !selection.rangeCount) return
      const ranges = Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index))
        .sort((left, right) => left.compareBoundaryPoints(0, right))
      const range = ranges[0]
      if (!root.contains(range.startContainer) || !root.contains(range.endContainer)
        || elementFor(range.startContainer)?.closest(controlSelector)
        || elementFor(range.endContainer)?.closest(controlSelector)) {
        setTarget(null)
        return
      }
      for (const element of root.querySelectorAll('[data-speech-source-id]')) {
        const sourceId = element.dataset.speechSourceId
        const message = latest.current.find(item => messageSpeechId(conversationId, item.id) === sourceId)
        if (!message?.content) continue
        const source = createSpeechSource(element, sourceId, message.content)
        for (const mapping of source.mappings) {
          const { node, nodeStart, nodeEnd } = mapping
          if (elementFor(node)?.closest(controlSelector)) continue
          if (range.comparePoint(node, nodeEnd) < 0 || range.comparePoint(node, nodeStart) > 0) continue
          const start = range.startContainer === node ? Math.max(nodeStart, range.startOffset) : nodeStart
          const end = range.endContainer === node ? Math.min(nodeEnd, range.endOffset) : nodeEnd
          if (start >= end) continue
          setTarget({
            scope,
            sourceId,
            text: source.text,
            start: mapping.start + start - nodeStart,
            preview: selection.toString().trim().slice(0, 100),
          })
          return
        }
      }
      setTarget(null)
    }
    const pointerDown = event => {
      if (!toolbarRef.current?.contains(event.target)) setTarget(null)
    }
    const focus = event => {
      if (elementFor(event.target)?.closest(editorSelector)) setTarget(null)
    }
    const keyDown = event => {
      if (event.key === 'Escape') setTarget(null)
    }
    document.addEventListener('selectionchange', select)
    document.addEventListener('pointerdown', pointerDown, true)
    document.addEventListener('focusin', focus)
    document.addEventListener('keydown', keyDown)
    return () => {
      document.removeEventListener('selectionchange', select)
      document.removeEventListener('pointerdown', pointerDown, true)
      document.removeEventListener('focusin', focus)
      document.removeEventListener('keydown', keyDown)
    }
  }, [scope, conversationId, speechRef])

  const validTarget = target?.scope === scope && messages.some(message =>
    messageSpeechId(conversationId, message.id) === target.sourceId && message.content === target.text)

  return { target: validTarget ? target : null, toolbarRef, clear: () => setTarget(null) }
}

export default useSpeechSelection
