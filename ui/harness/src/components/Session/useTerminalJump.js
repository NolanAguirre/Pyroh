import { createContext, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useBrowserLocation } from 'component-library'

export const TerminalIndexContext = createContext(null)

const useTerminalJump = ({ scrollRef, scrollRestored }) => {
  const { url, navigate } = useBrowserLocation()
  const target = url.searchParams.get('preparedTerminal')
  const lastJump = useRef(null)
  const [cards, setCards] = useState(new Map())

  // Index the same cards the transcript renders, including merged tool results and retries.
  const register = useCallback((node, item) => {
    setCards(previous => new Map(previous).set(node, item))
    return () => setCards(previous => {
      const next = new Map(previous)
      next.delete(node)
      return next
    })
  }, [])

  const terminals = useMemo(() => {
    const byId = new Map()
    for (const [node, item] of cards) {
      if (!byId.has(item.id) || item.state === 'submitted') byId.set(item.id, { ...item, node })
    }
    return [...byId.values()].sort((a, b) => {
      return a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
    })
  }, [cards])
  const selected = terminals.find(item => item.id === target)

  const hrefFor = id => {
    const next = new URL(url)
    next.searchParams.set('preparedTerminal', id)
    return next.href
  }

  const reveal = useCallback(item => {
    if (!item.expanded) {
      lastJump.current = null
      item.setExpanded(true)
      return
    }
    scrollRestored.current = true
    item.node.focus({ preventScroll: true })
    item.node.scrollIntoView({ block: 'start', inline: 'nearest' })
    lastJump.current = item.id
  }, [scrollRestored])

  const onJump = (event, id) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (id === target) {
      reveal(selected)
      return
    }
    const terminalReturnTop = scrollRef.current.scrollTop
    window.history.replaceState({ ...window.history.state, terminalReturnTop }, '', url)
    navigate(hrefFor(id))
  }

  useLayoutEffect(() => {
    if (!target) {
      if (!lastJump.current) return
      lastJump.current = null
      const top = window.history.state?.terminalReturnTop
      if (Number.isFinite(top)) scrollRef.current.scrollTop = top
      return
    }
    // Wait for the card on replay, then leave the reader's scroll position alone.
    if (selected?.node.isConnected && lastJump.current !== target) reveal(selected)
  }, [target, selected, reveal, scrollRef])

  return { register, terminals, hrefFor, onJump }
}

export default useTerminalJump
