import { useLayoutEffect, useRef } from 'react'

const useTerminalJump = ({ sessionId, url, navigate, scrollRef, scrollRestored, filter, setFilter, events }) => {
  const fragment = new URLSearchParams(url.hash.slice(1))
  const target = fragment.get('chat') === sessionId ? fragment.get('preparedTerminal') : null
  const lastJump = useRef(null)

  const hrefFor = id => {
    const next = new URL(url)
    next.hash = new URLSearchParams({ chat: sessionId, preparedTerminal: id }).toString()
    return next.href
  }

  const reveal = id => {
    const card = scrollRef.current?.querySelector(`[data-prepared-terminal="${CSS.escape(id)}"]`)
    if (!card) return
    scrollRestored.current = true
    card.focus({ preventScroll: true })
    card.scrollIntoView({ block: 'start', inline: 'nearest' })
    lastJump.current = id
  }

  const onJump = (event, id) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    setFilter(null)
    if (id === target) {
      lastJump.current = null
      reveal(id)
      return
    }
    const terminalReturn = { sessionId, top: scrollRef.current.scrollTop, filter }
    window.history.replaceState({ ...window.history.state, terminalReturn }, '', url)
    navigate(hrefFor(id))
  }

  useLayoutEffect(() => {
    if (!target) {
      if (!lastJump.current) return
      lastJump.current = null
      const saved = window.history.state?.terminalReturn
      if (saved?.sessionId !== sessionId) return
      setFilter(saved.filter)
      scrollRef.current.scrollTop = saved.top
      return
    }
    // The card may arrive later during replay. Stop following it once it is visible.
    if (lastJump.current !== target) reveal(target)
  }, [sessionId, target, events])

  return { hrefFor, onJump }
}

export default useTerminalJump
